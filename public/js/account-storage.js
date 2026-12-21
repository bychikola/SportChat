let scope = 'guest';
export function selectStorageAccount(id) {
  scope = id ? 'account:' + id : 'guest';
  document.dispatchEvent(new Event('sportchat:storage-scope'));
}

export const personalStorage = {
  getItem(key) { return localStorage.getItem(scope + ':' + key); },
  setItem(key, value) { localStorage.setItem(scope + ':' + key, value); },
  removeItem(key) { localStorage.removeItem(scope + ':' + key); },
};
