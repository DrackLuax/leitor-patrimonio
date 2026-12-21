/**
 * Serviço de envio de e-mails do Leitor de Patrimônio.
 *
 * Publique como "App da Web" (Executar como: Eu | Quem pode acessar: Qualquer pessoa).
 * Em Configurações do projeto > Propriedades do script, crie a propriedade
 *   TOKEN = uma chave longa e secreta (a mesma digitada no app).
 *
 * Os e-mails saem da conta Google que publicou o script.
 * O script só envia o modelo de movimentação de patrimônio: mesmo que alguém
 * descubra a chave, não consegue mandar mensagens com outro conteúdo.
 */

var MAX_DESTINATARIOS = 5;
var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function doPost(e) {
  try {
    var dados = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token) return resposta({ ok: false, erro: 'Script sem TOKEN configurado.' });
    if (!dados.token || dados.token !== token) return resposta({ ok: false, erro: 'Chave de acesso incorreta.' });

    var destinatarios = (dados.destinatarios || []).map(limpar).filter(Boolean);
    var usuario = dados.usuario || {};
    var remetente = dados.remetente || {};
    if (!destinatarios.length) return resposta({ ok: false, erro: 'Nenhum destinatário.' });
    if (destinatarios.length > MAX_DESTINATARIOS) return resposta({ ok: false, erro: 'Destinatários demais.' });
    var todos = destinatarios.slice();
    if (usuario.email) todos.push(limpar(usuario.email));
    for (var i = 0; i < todos.length; i++) {
      if (!EMAIL_RE.test(todos[i])) return resposta({ ok: false, erro: 'E-mail inválido: ' + todos[i] });
    }
    // remove repetidos (ex.: usuário também está na lista de quem recebe)
    todos = todos.filter(function (v, idx) { return todos.indexOf(v) === idx; });

    var msg = dados.teste ? mensagemTeste(dados) : mensagemMovimentacao(dados);
    if (!msg) return resposta({ ok: false, erro: 'Dados do patrimônio ou UL destino ausentes.' });

    var opcoes = { htmlBody: msg.html, name: texto(remetente.nome, 60) || 'Leitor de Patrimônio' };
    if (remetente.email && EMAIL_RE.test(limpar(remetente.email))) opcoes.replyTo = limpar(remetente.email);

    // Um e-mail separado para cada pessoa.
    todos.forEach(function (para) {
      MailApp.sendEmail(para, msg.assunto, msg.texto, opcoes);
    });

    return resposta({ ok: true, enviados: todos, cotaRestante: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return resposta({ ok: false, erro: 'Erro no serviço: ' + err.message });
  }
}

function doGet() {
  return resposta({ ok: true, servico: 'Leitor de Patrimônio', mensagem: 'Serviço ativo. Use o app para enviar.' });
}

function mensagemMovimentacao(d) {
  var bem = d.bem || {};
  var patrimonio = texto(bem.patrimonio, 20);
  var destino = texto(d.destino, 120);
  if (!patrimonio || !destino) return null;
  var linhas = [
    ['Patrimônio (plaqueta)', patrimonio],
    ['Nome do patrimônio', texto(bem.nome, 400)],
    ['Descrição completa', texto(bem.descricao, 1200)],
    ['Localização atual (acervo)', texto(bem.localizacao, 400)],
    ['Situação física', texto(bem.situacao, 40)],
    ['UL DESTINO', destino],
    ['Coletado por', [texto((d.usuario || {}).nome, 80), texto((d.usuario || {}).email, 120)].filter(String).join(' — ')],
    ['Data e hora', texto(d.dataHora, 40)]
  ];
  return {
    assunto: 'Movimentação de patrimônio ' + patrimonio + ' → ' + destino,
    texto: linhas.map(function (l) { return l[0] + ': ' + l[1]; }).join('\n'),
    html: modeloHtml('Movimentação de patrimônio', linhas, 'UL DESTINO')
  };
}

function mensagemTeste(d) {
  var linhas = [
    ['Teste', 'Se você recebeu este e-mail, o envio do Leitor de Patrimônio está funcionando.'],
    ['Configurado por', [texto((d.usuario || {}).nome, 80), texto((d.usuario || {}).email, 120)].filter(String).join(' — ')],
    ['Data e hora', texto(d.dataHora, 40)]
  ];
  return {
    assunto: 'Teste — Leitor de Patrimônio',
    texto: linhas.map(function (l) { return l[0] + ': ' + l[1]; }).join('\n'),
    html: modeloHtml('E-mail de teste', linhas, '')
  };
}

function modeloHtml(titulo, linhas, destaque) {
  var corpo = linhas.map(function (l) {
    var forte = l[0] === destaque;
    return '<tr>' +
      '<td style="padding:10px 12px;border-bottom:1px solid #e3e6ee;color:#5d6475;font-size:13px;width:38%;vertical-align:top">' + html(l[0]) + '</td>' +
      '<td style="padding:10px 12px;border-bottom:1px solid #e3e6ee;font-size:14px;' +
      (forte ? 'font-weight:700;color:#d32020;font-size:16px' : 'color:#1a1d26') + '">' + html(l[1] || '—') + '</td></tr>';
  }).join('');
  return '<div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto">' +
    '<div style="background:#1c2b6b;color:#fff;padding:16px 18px;border-radius:10px 10px 0 0;font-size:17px;font-weight:700">' + html(titulo) + '</div>' +
    '<table style="width:100%;border-collapse:collapse;border:1px solid #e3e6ee;border-top:0">' + corpo + '</table>' +
    '<p style="color:#8a90a0;font-size:12px;margin-top:12px">Mensagem automática enviada pelo Leitor de Patrimônio.</p></div>';
}

function limpar(s) { return String(s || '').trim().toLowerCase(); }
function texto(s, max) { return String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim().slice(0, max); }
function html(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function resposta(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
