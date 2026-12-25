import {
  flushPendingVaultEncryption,
  isVaultKeyHydrating,
  resetVaultModuleStateForTest,
  safeLocalStorageSet,
  safeProtectedGet,
  safeProtectedSet,
  storageService,
} from '../src/services/storageService';

describe('Vault hydration failure guards (no infinite skeleton)', () => {
  const originalLocalStorage = (globalThis as any).localStorage;
  const originalWindow = (globalThis as any).window;
  const originalCustomEvent = (globalThis as any).CustomEvent;
  const dispatchedEvents: Array<{ type: string; detail?: any }> = [];
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    dispatchedEvents.length = 0;

    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    class MockCustomEvent {
      type: string;
      detail: any;
      constructor(type: string, init?: { detail?: any }) {
        this.type = type;
        this.detail = init?.detail;
      }
    }
    (globalThis as any).CustomEvent = MockCustomEvent;
    (globalThis as any).window = {
      dispatchEvent: (ev: { type: string; detail?: any }) => {
        dispatchedEvents.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    };

    resetVaultModuleStateForTest();
  });

  afterAll(() => {
    (globalThis as any).localStorage = originalLocalStorage;
    (globalThis as any).window = originalWindow;
    (globalThis as any).CustomEvent = originalCustomEvent;
  });

  test('dispatches fairshare:vault-hydrated on failed decryption and never loops indefinitely', async () => {
    const key = 'fairshare_contacts_acc_test_ONLINE';
    const corruptCipher = 'fs_aes_v1:invalid_iv:invalid_payload';
    safeLocalStorageSet(key, corruptCipher);

    expect(safeProtectedGet(key)).toBeNull();
    expect(isVaultKeyHydrating(key)).toBe(true);

    await flushPendingVaultEncryption();

    expect(isVaultKeyHydrating(key)).toBe(false);
    expect(dispatchedEvents.some((e) => e.type === 'fairshare:vault-hydrated' && e.detail?.key === key && e.detail?.failed === true)).toBe(true);

    // Subsequent reads of the same corrupt cipher must NOT re-enter hydrating state
    expect(safeProtectedGet(key)).toBeNull();
    expect(isVaultKeyHydrating(key)).toBe(false);
    expect(storageService.isSliceHydrating('fairshare_contacts', 'acc_test')).toBe(false);
  });

  test('corrupt or hydrating acc_main alias does not keep explicit acc_current slice hydrating', async () => {
    const mainKey = 'fairshare_contacts_acc_main_ONLINE';
    safeLocalStorageSet(mainKey, 'fs_aes_v1:bad_iv:bad_cipher');

    safeProtectedGet(mainKey);
    expect(isVaultKeyHydrating(mainKey)).toBe(true);
    expect(storageService.isSliceHydrating('fairshare_contacts', 'acc_current')).toBe(false);

    await flushPendingVaultEncryption();
    expect(isVaultKeyHydrating(mainKey)).toBe(false);
  });

  test('overwriting a failed key with safeProtectedSet clears the failure state', async () => {
    const key = 'fairshare_contacts_acc_recover_ONLINE';
    safeLocalStorageSet(key, 'fs_aes_v1:bad_iv:bad_cipher');

    safeProtectedGet(key);
    await flushPendingVaultEncryption();
    expect(safeProtectedGet(key)).toBeNull();
    expect(isVaultKeyHydrating(key)).toBe(false);

    expect(safeProtectedSet(key, JSON.stringify([{ id: 'c1', name: 'Sara' }]))).toBe(true);
    expect(safeProtectedGet(key)).toBe(JSON.stringify([{ id: 'c1', name: 'Sara' }]));
    await flushPendingVaultEncryption();
  });
});
