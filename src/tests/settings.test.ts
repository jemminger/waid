import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri plugins
const mockSave = vi.fn();
const mockOpen = vi.fn();
const mockReadFile = vi.fn();
const mockWriteFile = vi.fn();
const mockRemove = vi.fn();
const mockRename = vi.fn();
const mockCloseDb = vi.fn();
const mockReload = vi.fn();

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: (...args: unknown[]) => mockSave(...args),
  open: (...args: unknown[]) => mockOpen(...args),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: (...args: unknown[]) => mockReadFile(...args),
  writeFile: (...args: unknown[]) => mockWriteFile(...args),
  remove: (...args: unknown[]) => mockRemove(...args),
  rename: (...args: unknown[]) => mockRename(...args),
  BaseDirectory: { AppData: 26 },
}));

vi.mock('#lib/db.ts', () => ({
  closeDb: () => mockCloseDb(),
}));

// settings.ts picks the db filename from the Vite mode
const DB_FILENAME = import.meta.env.DEV ? 'waid-dev.db' : 'waid.db';
const DB_IMPORT_TMP = DB_FILENAME + '.import';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('window', { location: { reload: mockReload } });
});

describe('exportDb', () => {
  it('reads db from AppData and writes to user-chosen destination', async () => {
    const { exportDb } = await import('#lib/settings.ts');

    const fakeData = new Uint8Array([1, 2, 3]);
    mockSave.mockResolvedValue('/users/me/Desktop/backup.db');
    mockReadFile.mockResolvedValue(fakeData);
    mockWriteFile.mockResolvedValue(undefined);

    await exportDb();

    expect(mockSave).toHaveBeenCalledWith({
      defaultPath: DB_FILENAME,
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    });
    expect(mockReadFile).toHaveBeenCalledWith(DB_FILENAME, { baseDir: 26 });
    expect(mockWriteFile).toHaveBeenCalledWith(
      '/users/me/Desktop/backup.db',
      fakeData,
    );
  });

  it('does nothing when user cancels save dialog', async () => {
    const { exportDb } = await import('#lib/settings.ts');

    mockSave.mockResolvedValue(null);

    await exportDb();

    expect(mockReadFile).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
  });
});

describe('importDb', () => {
  it('stages the chosen file, swaps it in for the db, then reloads', async () => {
    const { importDb } = await import('#lib/settings.ts');

    const fakeData = new Uint8Array([4, 5, 6]);
    mockOpen.mockResolvedValue('/users/me/backup.db');
    mockReadFile.mockResolvedValue(fakeData);

    await importDb();

    expect(mockOpen).toHaveBeenCalledWith({
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
      multiple: false,
    });
    expect(mockReadFile).toHaveBeenCalledWith('/users/me/backup.db');
    expect(mockWriteFile).toHaveBeenCalledWith(DB_IMPORT_TMP, fakeData, { baseDir: 26 });
    expect(mockCloseDb).toHaveBeenCalled();
    expect(mockRemove).toHaveBeenCalledWith(DB_FILENAME, { baseDir: 26 });
    expect(mockRename).toHaveBeenCalledWith(DB_IMPORT_TMP, DB_FILENAME, {
      oldPathBaseDir: 26,
      newPathBaseDir: 26,
    });
    expect(mockReload).toHaveBeenCalled();
  });

  it('does nothing when user cancels open dialog', async () => {
    const { importDb } = await import('#lib/settings.ts');

    mockOpen.mockResolvedValue(null);

    await importDb();

    expect(mockReadFile).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
    expect(mockCloseDb).not.toHaveBeenCalled();
    expect(mockReload).not.toHaveBeenCalled();
  });
});

describe('resetDb', () => {
  it('closes and removes the db from AppData, then reloads', async () => {
    const { resetDb } = await import('#lib/settings.ts');

    await resetDb();

    expect(mockCloseDb).toHaveBeenCalled();
    expect(mockRemove).toHaveBeenCalledWith(DB_FILENAME, { baseDir: 26 });
    expect(mockReload).toHaveBeenCalled();
  });
});
