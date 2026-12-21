/*
 * Armazenamento local no aparelho (IndexedDB).
 * Guarda o acervo (lista de bens), as configurações e o histórico de envios.
 */
(function () {
  'use strict';

  const NOME = 'leitor-patrimonio';
  const VERSAO = 1;
  let conexao = null;

  function abrir() {
    if (conexao) return conexao;
    conexao = new Promise((resolve, reject) => {
      const req = indexedDB.open(NOME, VERSAO);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('historico')) {
          db.createObjectStore('historico', { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return conexao;
  }

  async function tx(store, modo, fn) {
    const db = await abrir();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, modo);
      const s = t.objectStore(store);
      let resultado;
      Promise.resolve(fn(s)).then(r => { resultado = r; });
      t.oncomplete = () => resolve(resultado instanceof IDBRequest ? resultado.result : resultado);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  const DB = {
    get: (chave) => tx('kv', 'readonly', s => s.get(chave)),
    set: (chave, valor) => tx('kv', 'readwrite', s => s.put(valor, chave)),
    historico: {
      adicionar: (item) => tx('historico', 'readwrite', s => s.add(item)),
      atualizar: (item) => tx('historico', 'readwrite', s => s.put(item)),
      todos: () => tx('historico', 'readonly', s => s.getAll()),
      limpar: () => tx('historico', 'readwrite', s => s.clear())
    }
  };

  window.DB = DB;
})();
