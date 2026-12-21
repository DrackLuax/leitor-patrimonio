/*
 * Leitor do "Relatório Analítico de Bens Móveis (Ordenado por Patrimônio)".
 * Recebe um documento aberto com pdf.js e devolve a lista de bens.
 * Funciona no navegador (window.AcervoParser) e no Node (module.exports).
 */
(function (root) {
  'use strict';

  const PATRIMONIO_RE = /^[A-Z]{0,3}\d{5,10}$/;
  const ITEM_RE = /^\d{1,6}$/;
  const SIT_FISICA = ['BOM', 'REGULAR', 'RUIM', 'OCIOSO', 'INSERVÍVEL', 'INSERVIVEL', 'ANTIECONÔMICO', 'ANTIECONOMICO', 'IRRECUPERÁVEL', 'IRRECUPERAVEL', 'NOVO', 'PÉSSIMO', 'PESSIMO'];

  function normalizarEspacos(s) {
    return s.replace(/\s+/g, ' ').replace(/\s+-\s+-\s+/g, ' - ').trim();
  }

  // Junta as linhas de uma célula. Palavras partidas no fim da linha
  // (ex.: "DESFAZIMENTO_LO" + "CAL") são coladas sem espaço.
  function juntarLinhas(linhas) {
    let out = '';
    for (const l of linhas) {
      const t = l.trim();
      if (!t) continue;
      if (!out) { out = t; continue; }
      const colar = /[A-Z0-9_]$/.test(out) && /_[A-Z0-9]*$/.test(out.split(' ').pop());
      out += (colar ? '' : ' ') + t;
    }
    return normalizarEspacos(out);
  }

  // Situação física pode quebrar no meio da palavra (ex.: "ANTIECONÔ" + "MICO").
  function juntarPalavra(a, b) {
    if (!a) return b;
    return /[A-ZÀ-Ú]$/.test(a) && /^[A-ZÀ-Ú]/.test(b) && !/ /.test(a) && a.length < 10 ? a + b : a + ' ' + b;
  }

  // Gera um nome curto e legível a partir da descrição completa.
  function nomeCurto(descricao) {
    let d = descricao;
    const comp = d.match(/DESCRI[CÇ][AÃ]O COMPLEMENTAR:\s*(.+)$/i);
    const tipo = d.split(' - ')[0].trim();
    if (comp) {
      let resto = comp[1].trim();
      resto = resto.replace(/\s*-?\s*ANTIGO DO ANTIGO:\s*\S+\s*-?/i, ' ').trim();
      return normalizarEspacos(tipo && !resto.toUpperCase().startsWith(tipo) ? tipo + ' — ' + resto : resto);
    }
    d = d.replace(/\s*-?\s*ANTIGO DO ANTIGO:\s*\S+\s*-?/i, ' ');
    return normalizarEspacos(d).replace(/\s*-\s*$/, '');
  }

  async function lerPagina(page) {
    const tc = await page.getTextContent();
    return tc.items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ x: it.transform[4], y: it.transform[5], s: it.str }));
  }

  // Encontra a linha de cabeçalho da tabela e a posição Y onde os dados começam.
  function cabecalho(itens) {
    const h = itens.find(i => i.s.trim() === 'Patrimônio');
    return h ? h.y : null;
  }

  async function parse(pdf, onProgress) {
    const bens = [];
    let atual = null;   // registro em montagem (pode atravessar páginas)
    let cols = null;    // posições X das colunas do registro atual
    let ultimoLocX = 0;

    function fechar() {
      if (!atual) return;
      const descricao = juntarLinhas(atual.desc);
      bens.push({
        patrimonio: atual.patrimonio,
        antigo: atual.antigo,
        descricao,
        nome: nomeCurto(descricao),
        localizacao: juntarLinhas(atual.loc),
        situacao: normalizarEspacos(atual.sit),
        valor: atual.valor
      });
      atual = null;
    }

    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const itens = await lerPagina(page);
      page.cleanup && page.cleanup();
      const yHead = cabecalho(itens);
      // Somente o corpo da tabela: abaixo do cabeçalho e acima do rodapé.
      const corpo = itens.filter(i => (yHead == null || i.y < yHead - 2) && !/\.jasper$|^Página \d+ de \d+$/.test(i.s.trim()) && i.y > 30);

      // Agrupa por linha (mesmo Y).
      const linhas = new Map();
      for (const it of corpo) {
        const k = Math.round(it.y * 2) / 2;
        if (!linhas.has(k)) linhas.set(k, []);
        linhas.get(k).push(it);
      }
      const ys = [...linhas.keys()].sort((a, b) => b - a);

      for (const y of ys) {
        const ln = linhas.get(y).sort((a, b) => a.x - b.x);
        // Rodapé de totais na última página: encerra o registro atual.
        if (ln.some(i => /Total|^R\$/.test(i.s.trim()))) { fechar(); cols = null; break; }
        const t0 = ln[0] && ln[0].s.trim();
        const t1 = ln[1] && ln[1].s.trim();
        const inicio = ln.length >= 4 && ITEM_RE.test(t0) && ln[0].x < 60 && PATRIMONIO_RE.test(t1 || '');

        if (inicio) {
          fechar();
          // ordem: item, patrimônio, antigo, descrição, localização, situação, valor aquisição, valor atual
          const c = ln;
          atual = {
            patrimonio: c[1].s.trim(),
            antigo: (c[2] && PATRIMONIO_RE.test(c[2].s.trim())) ? c[2].s.trim() : '',
            desc: [], loc: [], sit: '', valor: ''
          };
          let resto = atual.antigo ? c.slice(3) : c.slice(2);
          // Às vezes a descrição curta e a localização vêm num único trecho
          // ("APARELHO DE TELEFONE IP 36576 - 01005953 -"). Separa os dois.
          const m0 = resto[0] && resto[0].s.match(/^(.*\S)\s+(\d{5} - \d{8} -.*)$/);
          if (m0) {
            const locX = ultimoLocX || 286;
            resto = [{ x: resto[0].x, s: m0[1] }, { x: locX, s: m0[2] }].concat(resto.slice(1));
          }
          // resto = [descrição, localização, situação, valor aquisição, valor atual]
          cols = {
            desc: resto[0] ? resto[0].x : 170,
            loc: resto[1] ? resto[1].x : 285,
            sit: 0
          };
          // Descrição e localização são alinhadas à esquerda; a situação é
          // centralizada e começa bem depois do início da localização.
          cols.sit = cols.loc + 40;
          if (!m0) ultimoLocX = cols.loc;
          const sit = [];
          for (const it of resto) {
            const s = it.s.trim();
            if (it.x < cols.loc - 3) atual.desc.push(s);
            else if (it.x < cols.sit - 3) atual.loc.push(s);
            else if (/^[\d.]+,\d{2}$/.test(s)) { if (!atual.valor) atual.valor = s; }
            else sit.push(s);
          }
          atual.sit = sit.join(' ');
          continue;
        }

        if (!atual || !cols) continue;
        // Linha de continuação: distribui pelas colunas por proximidade do X.
        const d = [], l = [], st = [];
        for (const it of ln) {
          const s = it.s.trim();
          if (it.x < cols.desc - 15) continue;               // lixo à esquerda
          if (/^[\d.]+,\d{2}$/.test(s)) continue;            // valores
          if (it.x >= cols.sit - 3) st.push(s);
          else if (it.x < cols.loc - 3) d.push(s);
          else l.push(s);
        }
        if (d.length) atual.desc.push(d.join(' '));
        if (l.length) atual.loc.push(l.join(' '));
        if (st.length) atual.sit = juntarPalavra(atual.sit, st.join(' '));
      }
      if (onProgress) onProgress(p, pdf.numPages);
    }
    fechar();
    return bens;
  }

  const api = { parse, nomeCurto };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AcervoParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
