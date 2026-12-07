// Painel lateral: UI simples de chat + contexto da aba atual.
// Não fala com a Cloud diretamente; tudo passa pelo service worker.
(function () {
  'use strict';

  var messagesEl = document.getElementById('messages');
  var inputEl = document.getElementById('input');
  var tabEl = document.getElementById('tab');
  var tokenEl = document.getElementById('token');
  var pageContext = null; // último conteúdo lido de content.js

  function addMessage(role, text) {
    var li = document.createElement('li');
    li.className = role;
    li.textContent = text;
    messagesEl.appendChild(li);
    li.scrollIntoView();
  }

  function sendToBackground(msg) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(msg, function (res) {
        resolve(res || { ok: false, error: 'Sem resposta do service worker.' });
      });
    });
  }

  async function refreshTab() {
    var res = await sendToBackground({ type: 'getTabContext' });
    if (res && res.ok) {
      tabEl.textContent = res.tab.title + '\n' + res.tab.url;
    } else {
      tabEl.textContent = 'Não foi possível ler a aba atual: ' + (res && res.error);
    }
  }

  async function readPage() {
    addMessage('system', 'A ler a página…');
    var res = await sendToBackground({ type: 'readPage' });
    if (!res || !res.ok) {
      addMessage('system', 'Falha ao ler a página: ' + (res && res.error));
      return;
    }
    pageContext = res.page;
    addMessage('system', 'Página lida: ' + res.page.title + ' (' + res.page.text.length + ' caracteres, ' + res.page.headings.length + ' títulos).');
  }

  async function sendChat(prompt) {
    var text = (prompt || inputEl.value || '').trim();
    if (!text) return;
    inputEl.value = '';
    addMessage('user', text);
    addMessage('system', 'A pensar…');
    var res = await sendToBackground({ type: 'chat', prompt: text, page: pageContext });
    // Remove o "A pensar…" (último system).
    var thinking = messagesEl.querySelector('li.system:last-child');
    if (thinking) thinking.remove();
    if (res && res.ok) {
      addMessage('assistant', res.reply);
    } else {
      addMessage('system', 'Erro: ' + (res && res.error));
    }
  }

  document.getElementById('send').addEventListener('click', function () { sendChat(); });
  inputEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') sendChat();
  });
  document.getElementById('readPage').addEventListener('click', readPage);
  document.getElementById('summarize').addEventListener('click', async function () {
    if (!pageContext) await readPage();
    if (pageContext) sendChat('Resume esta página em poucas linhas, com os pontos principais.');
  });
  document.getElementById('saveToken').addEventListener('click', async function () {
    var token = tokenEl.value.trim();
    if (!token) { addMessage('system', 'Cola primeiro o token Cloud.'); return; }
    var res = await sendToBackground({ type: 'saveToken', token: token });
    tokenEl.value = '';
    addMessage('system', res && res.ok ? 'Token guardado neste Chrome.' : 'Falha ao guardar: ' + (res && res.error));
  });

  // ---- Ponte WebSocket (lib/bridge.js, via background.js) ----
  var bridgeEl = document.getElementById('bridgeStatus');
  var sessionEl = document.getElementById('bridgeSession');
  var pairingEl = document.getElementById('bridgePairing');
  var approvalEl = document.getElementById('approval');
  var approvalTextEl = document.getElementById('approvalText');
  var pendingApprovalId = null;

  function renderBridge(b) {
    if (!b) return;
    bridgeEl.textContent = 'Ponte: ' + b.status;
    sessionEl.textContent = 'Sessão: ' + (b.sessionShort || '—');
    // O código nunca é mostrado por extenso: só se há um guardado.
    pairingEl.textContent = 'Código de pareamento: ' + (b.pairingCode ? '•••••• (guardado)' : '—');
    if (b.pendingApproval) showApproval(b.pendingApproval);
    else if (b.status !== 'awaiting-approval') { approvalEl.hidden = true; pendingApprovalId = null; }
  }

  function showApproval(req) {
    pendingApprovalId = req.id;
    approvalTextEl.textContent = 'O servidor pediu: ' + req.method + ' ' + JSON.stringify(req.params || {});
    approvalEl.hidden = false;
  }

  async function refreshBridge() {
    var res = await sendToBackground({ type: 'getBridgeStatus' });
    if (res && res.ok) renderBridge(res.bridge);
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === 'bridgeStatus' && msg.bridge) renderBridge(msg.bridge);
    if (msg && msg.type === 'bridgeApprovalRequest' && msg.request) showApproval(msg.request);
  });

  document.getElementById('savePairingCode').addEventListener('click', async function () {
    var codeEl = document.getElementById('pairingCode');
    var code = (codeEl.value || '').trim();
    if (!/^\d{6}$/.test(code)) { addMessage('system', 'O código de pareamento tem de ter 6 dígitos.'); return; }
    var res = await sendToBackground({ type: 'savePairingCode', code: code });
    codeEl.value = '';
    if (res && res.ok) { addMessage('system', 'Código de pareamento guardado. Agora podes ligar a ponte.'); refreshBridge(); }
    else addMessage('system', 'Falha ao guardar o código: ' + (res && res.error));
  });
  document.getElementById('connectBridge').addEventListener('click', async function () {
    var res = await sendToBackground({ type: 'connectBridge' });
    if (res && res.ok) {
      renderBridge(res.bridge);
      if (res.bridge && res.bridge.status === 'no-pairing-code') {
        addMessage('system', 'Guarda primeiro o código de pareamento do painel "Extensões conectadas".');
      }
    }
    else addMessage('system', 'Falha ao ligar a ponte: ' + (res && res.error));
  });
  document.getElementById('disconnectBridge').addEventListener('click', async function () {
    var res = await sendToBackground({ type: 'disconnectBridge' });
    if (res && res.ok) renderBridge(res.bridge);
  });
  document.getElementById('approveAction').addEventListener('click', async function () {
    if (pendingApprovalId === null) return;
    await sendToBackground({ type: 'approveBridgeAction', id: pendingApprovalId });
    approvalEl.hidden = true; pendingApprovalId = null; refreshBridge();
  });
  document.getElementById('denyAction').addEventListener('click', async function () {
    if (pendingApprovalId === null) return;
    await sendToBackground({ type: 'denyBridgeAction', id: pendingApprovalId });
    approvalEl.hidden = true; pendingApprovalId = null; refreshBridge();
  });

  // Carrega token guardado? Não mostramos o valor; só indicamos se existe.
  sendToBackground({ type: 'hasToken' }).then(function (res) {
    if (res && res.ok && res.hasToken) tokenEl.placeholder = 'Token guardado ✓ (cola outro para substituir)';
  });

  refreshBridge();
  setInterval(refreshBridge, 5000);

  refreshTab();
  // Atualiza o contexto quando o utilizador muda de aba.
  chrome.tabs.onActivated.addListener(refreshTab);
  chrome.tabs.onUpdated.addListener(function (_tabId, info) {
    if (info.status === 'complete') { pageContext = null; refreshTab(); }
  });
})();
