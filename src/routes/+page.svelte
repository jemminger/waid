<script lang="ts">
  import { getAllTasks, createTask, updateTask, closeTask, reopenTask, deleteTask, reorderTask } from '#lib/tasks.ts';
  import { dndzone } from 'svelte-dnd-action';
  import { slide } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { flipResize } from '#lib/flip-resize.ts';
  import groupCompletedTasks, { getOpenTasks } from '#lib/buckets.ts';
  import { formatTimestamp } from '#lib/dates.ts';
  import type { Task } from '#lib/types.ts';
  import { listen } from '@tauri-apps/api/event';
  import { checkForUpdates } from '#lib/updater.ts';
  import { getTheme, toggleTheme } from '#lib/theme.ts';
  import { exportDb, importDb, resetDb } from '#lib/settings.ts';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { getVersion } from '@tauri-apps/api/app';
  import { cloak } from '#lib/cloak.svelte.ts';
  import { getStorageMode, setStorageMode, getSyncEmail } from '#lib/sync-settings.ts';
  import { sendMagicLink, completeMagicLink, signOut, onAuthChange, checkForSignInLink, extractSignInLink } from '#lib/auth.ts';
  import { activateLocalProvider, activateSyncedProvider, getProvider } from '#lib/providers/index.ts';
  import type { StorageMode, AuthState, SyncStatus } from '#lib/types.ts';
  import { onOpenUrl, getCurrent as getLaunchUrls } from '@tauri-apps/plugin-deep-link';
  import { SyncedProvider } from '#lib/providers/synced-provider.ts';
  import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '#lib/components/ui/card/index.ts';
  import { Button } from '#lib/components/ui/button/index.ts';
  import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '#lib/components/ui/dialog/index.ts';
  import { Input } from '#lib/components/ui/input/index.ts';
  import { Textarea } from '#lib/components/ui/textarea/index.ts';
  import Plus from '@lucide/svelte/icons/plus';
  import Sun from '@lucide/svelte/icons/sun';
  import Moon from '@lucide/svelte/icons/moon';
  import Settings from '@lucide/svelte/icons/settings';

  const GITHUB_URL = 'https://github.com/jemminger/waid';

  let appVersion = $state('');
  $effect(() => {
    getVersion().then(v => { appVersion = v; });
  });

  let tasks = $state<Task[]>([]);
  let loading = $state(true);
  let searchQuery = $state('');
  let searchInput = $state<HTMLInputElement | null>(null);
  let dark = $state(getTheme() === 'dark');
  const isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

  function handleToggleTheme() {
    const next = toggleTheme();
    dark = next === 'dark';
  }

  function matchesSearch(task: Task): boolean {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (task.name?.toLowerCase().includes(q) ?? false) || task.details.toLowerCase().includes(q);
  }

  // Periodic time update so buckets refresh at day boundaries
  let now = $state(new Date());
  $effect(() => {
    const interval = setInterval(() => { now = new Date(); }, 60_000);
    return () => clearInterval(interval);
  });

  let filteredTasks = $derived(tasks.filter(matchesSearch));
  let completedBuckets = $derived(groupCompletedTasks(filteredTasks, now));

  // Infinite scroll: limit visible buckets
  const BUCKETS_PER_PAGE = 5;
  let visibleBucketCount = $state(BUCKETS_PER_PAGE);

  function loadMoreBuckets() {
    visibleBucketCount += BUCKETS_PER_PAGE;
  }

  // Drag/drop state for open tasks
  const DND_TYPE = 'tasks';
  let openItems = $state<Task[]>([]);
  $effect(() => {
    openItems = getOpenTasks(filteredTasks);
  });

  // Today bucket as a separate drop target
  let todayBucket = $derived(completedBuckets.find(b => b.label === 'Today'));
  let todayItems = $state<Task[]>([]);
  $effect(() => {
    todayItems = todayBucket?.tasks ?? [];
  });
  let otherBuckets = $derived(completedBuckets.filter(b => b.label !== 'Today'));
  let visibleOtherBuckets = $derived(otherBuckets.slice(0, visibleBucketCount));
  let hasMoreOtherBuckets = $derived(visibleBucketCount < otherBuckets.length);

  // Collapsible bucket state: default collapsed except Today/Yesterday
  let collapsedBuckets: Record<string, boolean> = $state({});
  let bucketsInitialized = false;
  $effect(() => {
    if (!bucketsInitialized && completedBuckets.length > 0) {
      bucketsInitialized = true;
      const initial: Record<string, boolean> = {};
      for (const bucket of completedBuckets) {
        if (bucket.label !== 'Today' && bucket.label !== 'Yesterday') {
          initial[bucket.label] = true;
        }
      }
      collapsedBuckets = initial;
    }
  });

  function handleDndConsider(e: CustomEvent<{ items: Task[] }>) {
    openItems = e.detail.items;
  }

  async function handleDndFinalize(e: CustomEvent<{ items: Task[] }>) {
    openItems = e.detail.items;
    for (let i = 0; i < openItems.length; i++) {
      if (openItems[i].position !== i) {
        await reorderTask(openItems[i].id, i);
      }
    }
    await loadTasks();
  }

  function handleTodayConsider(e: CustomEvent<{ items: Task[] }>) {
    todayItems = e.detail.items;
  }

  async function handleTodayFinalize(e: CustomEvent<{ items: Task[] }>) {
    todayItems = e.detail.items;
    // Close any task that was just dropped here (not already closed)
    for (const task of todayItems) {
      if (!task.closed_at) {
        await closeTask(task.id);
      }
    }
    await loadTasks();
  }

  // Task modal state
  let modalOpen = $state(false);
  let editingTask = $state<Task | null>(null);
  let taskName = $state('');
  let taskDetails = $state('');
  let nameInputRef = $state<HTMLInputElement | null>(null);

  // Settings dialog state
  let settingsOpen = $state(false);
  let confirmingReset = $state(false);

  // Data Storage / Sync state
  let storageMode = $state<StorageMode>('local');
  let authState = $state<AuthState>({ user: null, status: 'signed-out' });
  let syncStatus = $state<SyncStatus>('disconnected');
  let syncEmail = $state('');
  let magicLinkInput = $state('');
  let syncError = $state('');
  let syncLoading = $state(false);

  // Initialize storage mode and auth listener
  $effect(() => {
    let unsubAuth: (() => void) | null = null;

    (async () => {
      const [mode, email] = await Promise.all([getStorageMode(), getSyncEmail()]);
      storageMode = mode;
      if (email) syncEmail = email;

      unsubAuth = onAuthChange((user) => {
        if (user) {
          authState = { user: { uid: user.uid, email: user.email }, status: 'signed-in' };
          syncStatus = 'connected';
          if (storageMode === 'remote') {
            const provider = activateSyncedProvider(user.uid);
            provider.subscribe(() => loadTasks());
            provider.initialUpload().then(() => loadTasks());
          }
        } else {
          authState = { user: null, status: 'signed-out' };
          syncStatus = 'disconnected';
        }
      });
    })();

    return () => { if (unsubAuth) unsubAuth(); };
  });

  // Complete magic-link sign-in from deep links: links that arrive while the app
  // is running (onOpenUrl) and the link that launched it (getCurrent, needed on
  // mobile cold start). A link can be delivered by both, so handle each once.
  const handledSignInLinks = new Set<string>();

  async function handleDeepLinks(urls: string[] | null) {
    for (const url of urls ?? []) {
      const link = extractSignInLink(url);
      if (!link || handledSignInLinks.has(link)) continue;
      handledSignInLinks.add(link);
      try {
        await completeMagicLink(link);
      } catch (err) {
        syncError = String(err);
      }
    }
  }

  $effect(() => {
    const unlisten = onOpenUrl(handleDeepLinks);
    getLaunchUrls().then(handleDeepLinks).catch(() => {});
    return () => { unlisten.then((fn: () => void) => fn()); };
  });

  // Check for sign-in link in URL on startup (dev mode)
  $effect(() => {
    const link = checkForSignInLink();
    if (link) {
      completeMagicLink(link).catch(err => { syncError = String(err); });
    }
  });

  async function handleStorageModeChange(mode: StorageMode) {
    syncError = '';
    storageMode = mode;
    await setStorageMode(mode);

    if (mode === 'local') {
      await signOut();
      activateLocalProvider();
      syncStatus = 'disconnected';
      await loadTasks();
    }
  }

  async function handleSendMagicLink() {
    if (!syncEmail.trim()) return;
    syncError = '';
    syncLoading = true;
    try {
      await sendMagicLink(syncEmail.trim());
      authState = { ...authState, status: 'pending' };
    } catch (err) {
      syncError = String(err);
    } finally {
      syncLoading = false;
    }
  }

  async function handleCompleteMagicLink() {
    if (!magicLinkInput.trim()) return;
    syncError = '';
    syncLoading = true;
    try {
      await completeMagicLink(magicLinkInput.trim());
      magicLinkInput = '';
    } catch (err) {
      syncError = String(err);
    } finally {
      syncLoading = false;
    }
  }

  async function handleSignOut() {
    await signOut();
    activateLocalProvider();
    syncStatus = 'disconnected';
    authState = { user: null, status: 'signed-out' };
    await loadTasks();
  }

  $effect(() => {
    loadTasks();
  });

  // Check for updates silently after startup
  $effect(() => {
    const timeout = setTimeout(() => checkForUpdates(true), 3000);
    return () => clearTimeout(timeout);
  });


  $effect(() => {
    function handleKeydown(e: KeyboardEvent) {
      if (e.metaKey && e.key === ',') {
        e.preventDefault();
        confirmingReset = false;
        settingsOpen = !settingsOpen;
        return;
      }
      if (e.metaKey && e.key === 'n') {
        e.preventDefault();
        handleAddClick();
        return;
      }
      if (e.key === '?' && !modalOpen && !settingsOpen && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        searchInput?.focus();
      }
    }
    window.addEventListener('keydown', handleKeydown);
    return () => window.removeEventListener('keydown', handleKeydown);
  });

  // Listen for global shortcut event from Rust backend
  $effect(() => {
    const unlisten = listen('global-shortcut-new-task', () => {
      handleAddClick();
    });
    return () => { unlisten.then((fn) => fn()); };
  });

  async function loadTasks() {
    try {
      tasks = await getAllTasks();
    } catch (err) {
      console.error('Failed to load tasks:', err);
    } finally {
      loading = false;
      cloak.markTasksReady();
    }
  }

  function getTaskTitle(task: Task): string {
    if (task.name) return task.name;
    if (task.details) return task.details.split('\n')[0];
    return 'Untitled';
  }

  function getTruncatedDetails(task: Task): string {
    if (!task.details) return '';
    const lines = task.details.split('\n');
    const detailText = task.name ? task.details : lines.slice(1).join('\n');
    if (!detailText.trim()) return '';
    return detailText.length > 120 ? detailText.slice(0, 120) + '...' : detailText;
  }


  function handleTaskClick(task: Task) {
    editingTask = task;
    taskName = task.name ?? '';
    taskDetails = task.details ?? '';
    confirmingDelete = false;
    modalOpen = true;
  }

  function handleAddClick() {
    editingTask = null;
    taskName = '';
    taskDetails = '';
    modalOpen = true;
  }

  function toggleBucket(label: string) {
    collapsedBuckets = { ...collapsedBuckets, [label]: !collapsedBuckets[label] };
  }

  async function handleCreate() {
    await createTask({ name: taskName || null, details: taskDetails });
    await loadTasks();
    modalOpen = false;
  }

  async function handleSave() {
    if (!editingTask) return;
    await updateTask(editingTask.id, { name: taskName || null, details: taskDetails });
    await loadTasks();
    modalOpen = false;
  }

  async function handleComplete() {
    if (!editingTask) return;
    await closeTask(editingTask.id);
    await loadTasks();
    modalOpen = false;
  }

  async function handleReopen() {
    if (!editingTask) return;
    await reopenTask(editingTask.id);
    await loadTasks();
    modalOpen = false;
  }

  let confirmingDelete = $state(false);

  function handleDelete() {
    confirmingDelete = true;
  }

  async function confirmDelete() {
    if (!editingTask) return;
    await deleteTask(editingTask.id);
    await loadTasks();
    confirmingDelete = false;
    modalOpen = false;
  }

  function cancelDelete() {
    confirmingDelete = false;
  }

  // Settings actions
  async function handleExportDb() {
    await exportDb();
  }

  async function handleImportDb() {
    await importDb();
  }

  async function handleResetDb() {
    confirmingReset = true;
  }

  async function confirmReset() {
    await resetDb();
  }

  function cancelReset() {
    confirmingReset = false;
  }

  async function handleOpenGitHub() {
    await openUrl(GITHUB_URL);
  }

  // Pull-to-refresh (mobile only)
  let pullY = $state(0);
  let pulling = $state(false);
  let refreshing = $state(false);
  const PULL_THRESHOLD = 80;

  function handleTouchStart(e: TouchEvent) {
    if (!isMobile || window.scrollY > 0) return;
    pulling = true;
    pullY = 0;
  }

  function handleTouchMove(e: TouchEvent) {
    if (!pulling || window.scrollY > 0) { pulling = false; pullY = 0; return; }
    pullY = Math.min(e.touches[0].clientY - (e.target as Element).closest('.min-h-screen')!.getBoundingClientRect().top, PULL_THRESHOLD * 1.5);
  }

  async function handleTouchEnd() {
    if (!pulling) return;
    if (pullY >= PULL_THRESHOLD) {
      refreshing = true;
      await loadTasks();
      refreshing = false;
    }
    pulling = false;
    pullY = 0;
  }
</script>

<div class="min-h-screen bg-muted" role="presentation"
  ontouchstart={handleTouchStart}
  ontouchmove={handleTouchMove}
  ontouchend={handleTouchEnd}
>
  <!-- Pull-to-refresh indicator -->
  {#if isMobile && (pulling || refreshing)}
    <div class="flex justify-center py-2 text-xs text-muted-foreground transition-opacity"
      style="height: {pullY}px; opacity: {Math.min(pullY / PULL_THRESHOLD, 1)}">
      {refreshing ? 'Refreshing...' : pullY >= PULL_THRESHOLD ? 'Release to refresh' : 'Pull to refresh'}
    </div>
  {/if}

  <!-- Top Nav Bar -->
  <div class="sticky top-0 z-40 flex items-center gap-2 border-b border-border bg-background px-4 py-2 pt-[env(safe-area-inset-top,0px)]">
    <Input
      bind:value={searchQuery}
      bind:ref={searchInput}
      placeholder="Filter tasks... (? to focus)"
      class="flex-1 bg-transparent border-none shadow-none focus-visible:ring-0"
    />
    <Button variant="ghost" size="icon" onclick={handleAddClick} aria-label="New task">
      <Plus size={18} />
    </Button>
    <Button variant="ghost" size="icon" onclick={handleToggleTheme} aria-label="Toggle dark mode">
      {#if dark}
        <Sun size={18} />
      {:else}
        <Moon size={18} />
      {/if}
    </Button>
    <Button variant="ghost" size="icon" onclick={() => { confirmingReset = false; settingsOpen = true; }} aria-label="Settings">
      <Settings size={18} />
    </Button>
  </div>

  <div class="w-full px-4 py-6 pb-12">
    {#if loading}
      <div class="flex items-center justify-center py-12">
        <p class="text-muted-foreground text-sm">Loading tasks...</p>
      </div>
    {:else}
      <!-- Current Tasks -->
      <section class="mb-8 rounded-lg bg-green-500/[0.07] p-4 dark:bg-green-400/[0.1]">
        <h2 class="mb-4 text-lg font-semibold text-foreground">Current Tasks</h2>
        {#if openItems.length === 0}
          <div class="py-16 text-center">
            <p class="text-muted-foreground text-sm">Nothing here</p>
          </div>
        {:else}
          <div
            class="grid grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3"
            use:dndzone={{ items: openItems, flipDurationMs: 200, type: DND_TYPE, dragDisabled: isMobile }}
            use:flipResize={{ duration: 200 }}
            onconsider={handleDndConsider}
            onfinalize={handleDndFinalize}
          >
            {#each openItems as task (task.id)}
              <div animate:flip={{ duration: 200 }} transition:slide={{ duration: 200 }}>
                <Card
                  class="aspect-[5/4] max-sm:aspect-[5/2.4] cursor-pointer overflow-hidden bg-background transition-colors hover:bg-accent/50"
                  onclick={() => handleTaskClick(task)}
                >
                  <CardHeader class="pb-0">
                    <CardTitle class="text-sm">{getTaskTitle(task)}</CardTitle>
                    {#if getTruncatedDetails(task)}
                      <CardDescription class="line-clamp-4 whitespace-pre-line text-xs">
                        {getTruncatedDetails(task)}
                      </CardDescription>
                    {/if}
                  </CardHeader>
                  <CardContent class="pt-0">
                    <span class="text-muted-foreground text-[11px]">
                      {formatTimestamp(task.created_at)}
                    </span>
                  </CardContent>
                </Card>
              </div>
            {/each}
          </div>
        {/if}
      </section>

      <!-- Today bucket (drop target) -->
      <section class="mb-6 rounded-lg p-4 bg-blue-500/[0.07] dark:bg-blue-400/[0.1]">
        <button
          class="mb-3 flex w-full items-center gap-2 text-left"
          onclick={() => toggleBucket('Today')}
        >
          <span class="text-xs text-muted-foreground/70 transition-transform {collapsedBuckets['Today'] ? '' : 'rotate-90'}">&#9654;</span>
          <h3 class="text-sm font-medium text-muted-foreground">Today</h3>
          <span class="text-xs text-muted-foreground/70">({todayItems.length})</span>
        </button>
        {#if !collapsedBuckets['Today']}
          <div
            class="grid grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2 min-h-[60px]"
            use:dndzone={{ items: todayItems, flipDurationMs: 200, type: DND_TYPE, dragDisabled: true }}
            use:flipResize={{ duration: 200 }}
            onconsider={handleTodayConsider}
            onfinalize={handleTodayFinalize}
          >
            {#each todayItems as task (task.id)}
              <div animate:flip={{ duration: 200 }}>
                <Card
                  class="aspect-[5/4] max-sm:aspect-[5/2.4] cursor-pointer overflow-hidden bg-background opacity-70 transition-colors hover:opacity-90 hover:bg-accent/30"
                  onclick={() => handleTaskClick(task)}
                >
                  <CardHeader class="pb-0">
                    <CardTitle class="text-sm text-muted-foreground">{getTaskTitle(task)}</CardTitle>
                    {#if getTruncatedDetails(task)}
                      <CardDescription class="line-clamp-4 whitespace-pre-line text-xs">
                        {getTruncatedDetails(task)}
                      </CardDescription>
                    {/if}
                  </CardHeader>
                  <CardContent class="pt-0">
                    <span class="text-muted-foreground/70 text-[11px]">
                      {formatTimestamp(task.closed_at)}
                    </span>
                  </CardContent>
                </Card>
              </div>
            {/each}
          </div>
        {/if}
      </section>

      <!-- Other Completed Buckets -->
      {#if otherBuckets.length > 0}
        {#each visibleOtherBuckets as bucket (bucket.label)}
          <section class="mb-6 rounded-lg p-4 {bucket.label === 'Yesterday' ? 'bg-blue-500/[0.07] dark:bg-blue-400/[0.1]' : 'bg-black/[0.04] dark:bg-white/[0.04]'}" transition:slide={{ duration: 200 }}>
            <button
              class="mb-3 flex w-full items-center gap-2 text-left"
              onclick={() => toggleBucket(bucket.label)}
            >
              <span class="text-xs text-muted-foreground/70 transition-transform {collapsedBuckets[bucket.label] ? '' : 'rotate-90'}">&#9654;</span>
              <h3 class="text-sm font-medium text-muted-foreground">{bucket.label}</h3>
              <span class="text-xs text-muted-foreground/70">({bucket.tasks.length})</span>
            </button>
            {#if !collapsedBuckets[bucket.label]}
              <div class="grid grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2" use:flipResize={{ duration: 200 }}>
                {#each bucket.tasks as task (task.id)}
                  <Card
                    class="aspect-[5/4] max-sm:aspect-[5/2.4] cursor-pointer overflow-hidden bg-background opacity-70 transition-colors hover:opacity-90 hover:bg-accent/30"
                    onclick={() => handleTaskClick(task)}
                  >
                    <CardHeader class="pb-0">
                      <CardTitle class="text-sm text-muted-foreground">{getTaskTitle(task)}</CardTitle>
                      {#if getTruncatedDetails(task)}
                        <CardDescription class="line-clamp-4 text-xs">
                          {getTruncatedDetails(task)}
                        </CardDescription>
                      {/if}
                    </CardHeader>
                    <CardContent class="pt-0">
                      <span class="text-muted-foreground/70 text-[11px]">
                        {formatTimestamp(task.closed_at)}
                      </span>
                    </CardContent>
                  </Card>
                {/each}
              </div>
            {/if}
          </section>
        {/each}
        {#if hasMoreOtherBuckets}
          <div class="py-4 text-center">
            <Button variant="outline" onclick={loadMoreBuckets}>
              Show older
            </Button>
          </div>
        {/if}
      {/if}
    {/if}
  </div>
</div>

<!-- Task Modal -->
<Dialog bind:open={modalOpen}>
  <DialogContent onOpenAutoFocus={(e) => { e.preventDefault(); nameInputRef?.focus(); }}
    onkeydown={(e: KeyboardEvent) => {
      const isSave =
        (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.shiftKey)) ||
        (e.key.toLowerCase() === 's' && (e.metaKey || e.ctrlKey));
      if (isSave) {
        e.preventDefault();
        if (editingTask) handleSave();
        else handleCreate();
      }
    }}>
    <DialogHeader>
      <DialogTitle>{editingTask ? 'Edit Task' : 'New Task'}</DialogTitle>
      <DialogDescription class="sr-only">
        {editingTask ? 'Edit an existing task' : 'Create a new task'}
      </DialogDescription>
    </DialogHeader>

    <div class="flex flex-col gap-4 py-2">
      <Input
        bind:value={taskName}
        bind:ref={nameInputRef}
        placeholder="Task name (optional)"
      />
      <Textarea
        bind:value={taskDetails}
        placeholder="Details..."
        rows={8}
      />
    </div>

    <DialogFooter class="mt-8">
      {#if editingTask}
        {#if confirmingDelete}
          <div class="flex w-full flex-col items-center gap-3">
            <span class="text-sm text-destructive">Delete this task?</span>
            <div class="flex gap-2">
              <Button variant="outline" onclick={cancelDelete}>Cancel</Button>
              <Button variant="destructive" onclick={confirmDelete}>Confirm</Button>
            </div>
          </div>
        {:else}
          <Button onclick={handleSave} class="order-last">Save</Button>
          {#if editingTask.closed_at}
            <Button variant="outline" onclick={handleReopen} class="order-3">Reopen</Button>
          {:else}
            <Button variant="outline" onclick={handleComplete} class="order-3">Complete</Button>
          {/if}
          <div class="order-2 flex-1"></div>
          <Button variant="destructive" onclick={handleDelete} tabindex={-1} class="order-1">Delete</Button>
        {/if}
      {:else}
        <Button onclick={handleCreate}>Create</Button>
      {/if}
    </DialogFooter>
  </DialogContent>
</Dialog>

<!-- Settings Dialog -->
<Dialog bind:open={settingsOpen}>
  <DialogContent class="max-w-md">
    <DialogHeader>
      <DialogTitle>Settings</DialogTitle>
      <DialogDescription class="sr-only">Application settings</DialogDescription>
    </DialogHeader>

    <div class="flex flex-col gap-6 py-2">
      <!-- Appearance -->
      <section>
        <h3 class="mb-3 text-sm font-medium text-foreground">Appearance</h3>
        <div class="flex items-center justify-between">
          <span class="text-sm text-muted-foreground">Dark mode</span>
          <Button variant="outline" size="sm" onclick={handleToggleTheme}>
            {#if dark}
              <Sun size={14} class="mr-1.5" />
              Switch to light
            {:else}
              <Moon size={14} class="mr-1.5" />
              Switch to dark
            {/if}
          </Button>
        </div>
      </section>

      <hr class="border-border" />

      <!-- Data Storage -->
      <section>
        <h3 class="mb-3 text-sm font-medium text-foreground">Data Storage</h3>
        <div class="flex flex-col gap-3">
          <!-- Storage mode toggle -->
          <div class="flex rounded-md border border-border p-0.5">
            <button
              class="flex-1 rounded-sm px-3 py-1.5 text-sm font-medium cursor-pointer transition-colors {storageMode === 'local' ? 'bg-accent text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
              onclick={() => handleStorageModeChange('local')}
            >
              Local only
            </button>
            <button
              class="flex-1 rounded-sm px-3 py-1.5 text-sm font-medium cursor-pointer transition-colors {storageMode === 'remote' ? 'bg-accent text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
              onclick={() => handleStorageModeChange('remote')}
            >
              Remote (Firebase)
            </button>
          </div>

          {#if storageMode === 'remote'}
            <div class="flex flex-col gap-3 rounded-md border border-border bg-accent/30 p-3">
              {#if authState.status === 'signed-in'}
                <div class="flex items-center justify-between">
                  <div class="flex flex-col gap-0.5">
                    <span class="text-sm text-foreground">{authState.user?.email}</span>
                    <span class="text-xs text-muted-foreground">Sync: {syncStatus}</span>
                  </div>
                  <Button variant="outline" size="sm" onclick={handleSignOut}>
                    Sign out
                  </Button>
                </div>
              {:else if authState.status === 'pending'}
                <p class="text-sm text-muted-foreground">Check your email for the magic link.</p>
                <div class="flex items-center gap-2">
                  <Input
                    bind:value={magicLinkInput}
                    placeholder="Paste sign-in link here..."
                    class="h-9 flex-1 text-sm"
                  />
                  <Button variant="outline" size="sm" class="h-9 shrink-0" onclick={handleCompleteMagicLink} disabled={syncLoading}>
                    {syncLoading ? 'Verifying...' : 'Sign in'}
                  </Button>
                </div>
              {:else}
                <div class="flex items-center gap-2">
                  <Input
                    bind:value={syncEmail}
                    placeholder="Email address"
                    class="h-9 flex-1 text-sm"
                    type="email"
                  />
                  <Button variant="outline" size="sm" class="h-9 shrink-0" onclick={handleSendMagicLink} disabled={syncLoading}>
                    {syncLoading ? 'Sending...' : 'Send link'}
                  </Button>
                </div>
              {/if}
              {#if syncError}
                <span class="text-xs text-destructive">{syncError}</span>
              {/if}
            </div>
          {/if}
        </div>
      </section>

      <hr class="border-border" />

      <!-- Data -->
      <section>
        <h3 class="mb-3 text-sm font-medium text-foreground">Data</h3>
        <div class="flex flex-col items-center gap-2 px-4">
          <Button variant="outline" size="sm" class="w-full justify-center" onclick={handleImportDb}>
            Import database
          </Button>
          <Button variant="outline" size="sm" class="w-full justify-center" onclick={handleExportDb}>
            Export database
          </Button>
          {#if confirmingReset}
            <div class="flex w-full flex-col items-center gap-2 rounded-md border border-destructive/50 p-3">
              <span class="text-sm text-destructive">This will delete all data and restart the app.</span>
              <div class="flex gap-2">
                <Button variant="outline" size="sm" onclick={cancelReset}>Cancel</Button>
                <Button variant="destructive" size="sm" onclick={confirmReset}>Confirm reset</Button>
              </div>
            </div>
          {:else}
            <Button variant="outline" size="sm" class="w-full justify-center text-destructive hover:text-destructive" onclick={handleResetDb}>
              Reset database
            </Button>
          {/if}
        </div>
      </section>

      <hr class="border-border" />

      <!-- About -->
      <section>
        <h3 class="mb-3 text-sm font-medium text-foreground">About</h3>
        <div class="flex flex-col gap-1.5 text-sm text-muted-foreground">
          <span>waid v{appVersion}</span>
          <button
            class="text-left text-primary hover:underline"
            onclick={handleOpenGitHub}
          >
            {GITHUB_URL}
          </button>
        </div>
      </section>
    </div>
  </DialogContent>
</Dialog>
