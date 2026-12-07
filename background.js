// Service worker (MV3): abre o painel, gere o contexto da aba, fala com a
// Cloud (MCP) e é dono do ciclo de vida da ponte WebSocket (lib/bridge.js).
// Não há lógica de agente aqui; o cérebro é o Runtime ThinkIac.
'use strict';

importScripts('lib/thinkiac-client.js', 'lib/bridge.js');

var client = new ThinkIacClient(); // global definido em lib/thinkiac-client.js

// Executores da ponte: só a aba ativa, só no grupo da ponte (ver bridge.js).
var bridge = new ExtensionBridge({
  client: client,
  executors: {
    navigate: async function (tab, params) {
      if (!params || !params.url) throw new Error('browser.navigate precisa de url.');
      await chrome.tabs.update(tab.id, { url: params.url });
      return { ok: true, tabId: tab.id, url: params.url };
    },
    readPage: async function (tab) { return await readPage(tab); },
    action: async function (tab, kind, params) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      var res = await chrome.tabs.sendMessage(tab.id, { type: 'executeAction', action: { kind: kind, selector: params.selector, text: params.text } });
      if (res && res.error) throw new Error(res.error);
      return res || { ok: true };
    },
    screenshot: async function (tab) {
      var dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      return { ok: true, format: 'png', dataUrl: dataUrl };
    }
  }
});

bridge.onStatus = function (status, info) {
  // Difunde para o painel lateral (se estiver aberto; falha silenciosa se não).
  try { chrome.runtime.sendMessage({ type: 'bridgeStatus', status: status, info: info || {}, bridge: bridge.getStatus() }); } catch (e) {}
};
bridge.onApprovalRequest = function (req) {
  try { chrome.runtime.sendMessage({ type: 'bridgeApprovalRequest', request: req }); } catch (e) {}
  // Abre o painel para o utilizador ver o pedido (best-effort).
  chrome.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
    if (tabs && tabs[0]) chrome.sidePanel.open({ tabId: tabs[0].id }).catch(function () {});
  }).catch(function () {});
};

chrome.runtime.onInstalled.addListener(function () {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(function () {});
});

chrome.action.onClicked.addListener(function (tab) {
  chrome.sidePanel.open({ tabId: tab.id }).catch(function () {});
});

async function activeTab() {
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs || !tabs.length) throw new Error('Nenhuma aba ativa.');
  return tabs[0];
}

async function readPage(tab) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  var page = await chrome.tabs.sendMessage(tab.id, { type: 'extractPage' });
  if (!page) throw new Error('content.js não respondeu.');
  return page;
}

chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
  (async function () {
    try {
      if (msg.type === 'getTabContext') {
        var tab = await activeTab();
        sendResponse({ ok: true, tab: { id: tab.id, title: tab.title, url: tab.url } });
      } else if (msg.type === 'readPage') {
        var t = await activeTab();
        sendResponse({ ok: true, page: await readPage(t) });
      } else if (msg.type === 'hasToken') {
        sendResponse({ ok: true, hasToken: !!(await client.getToken()) });
      } else if (msg.type === 'saveToken') {
        await client.setToken(msg.token);
        sendResponse({ ok: true });
      } else if (msg.type === 'chat') {
        var page = msg.page;
        if (!page) {
          try { page = await readPage(await activeTab()); } catch (e) { page = null; }
        }
        var reply = await client.chat(msg.prompt, page);
        sendResponse({ ok: true, reply: reply });
      } else if (msg.type === 'getBridgeStatus') {
        sendResponse({ ok: true, bridge: bridge.getStatus() });
      } else if (msg.type === 'savePairingCode') {
        // Código de 6 dígitos gerado pelo painel "Extensões conectadas".
        var saved = await bridge.setPairingCode(msg.code);
        sendResponse({ ok: saved, bridge: bridge.getStatus(), error: saved ? undefined : 'O código tem de ter 6 dígitos.' });
      } else if (msg.type === 'connectBridge') {
        await bridge.connect();
        sendResponse({ ok: true, bridge: bridge.getStatus() });
      } else if (msg.type === 'disconnectBridge') {
        bridge.disconnect();
        sendResponse({ ok: true, bridge: bridge.getStatus() });
      } else if (msg.type === 'approveBridgeAction') {
        sendResponse({ ok: true, approved: bridge.approvePending(msg.id, true) });
      } else if (msg.type === 'denyBridgeAction') {
        sendResponse({ ok: true, approved: bridge.approvePending(msg.id, false) });
      } else {
        sendResponse({ ok: false, error: 'Mensagem desconhecida: ' + msg.type });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
    }
  })();
  return true; // resposta assíncrona
});
