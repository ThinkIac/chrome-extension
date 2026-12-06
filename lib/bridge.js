// Ponte extensão <-> Runtime (Fase V1, cliente).
// A extensão abre um WebSocket para o pacote do servidor
// (repo separado; endpoint ainda stub: o servidor ainda não o implementa).
// O servidor envia chamadas JSON-RPC (browser.*) e a ponte executa-as
// SÓ na aba ativa, SÓ no grupo de abas da ponte. Clicar/escrever exigem
// aprovação de uma só vez no painel lateral (por omissão: exigir).
// Sem build, sem dependências. Carregado pelo service worker via importScripts.
(function (global) {
  'use strict';

  var DEFAULT_URL = 'wss://thinkiac.cloud/extension';
  var BACKOFF = [1000, 2000, 4000, 8000, 16000, 30000];
  var WRITABLE = { 'browser.click': true, 'browser.type': true };

  function ExtensionBridge(options) {
    options = options || {};
    this.url = options.url || DEFAULT_URL;
    this.client = options.client || null; // ThinkIacClient, para o Bearer
    this.executors = options.executors || {}; // {navigate,readPage,click,type,screenshot}
    this.ws = null;
    this.status = 'disconnected'; // disconnected|connecting|connected|awaiting-approval|no-token
    this.sessionId = null;
    this.pairingCode = null;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.wantConnection = false;
    this.bridgeGroupId = null; // grupo de abas da ponte, fixado na 1ª chamada
    this.pendingApproval = null; // {id, method, params, resolve, reject}
    this.onStatus = null; // fn(status, info)
    this.onApprovalRequest = null; // fn({id, method, params})
  }

  ExtensionBridge.prototype._setStatus = function (status, info) {
    this.status = status;
    if (typeof this.onStatus === 'function') {
      try { this.onStatus(status, info || {}); } catch (e) {}
    }
  };

  ExtensionBridge.prototype._pairingCode = function () {
    // Código de 6 caracteres, só para parear no painel do workspace.
    // O servidor valida-o; a extensão nunca o envia para outro lado.
    var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    var code = '';
    for (var i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  };

  ExtensionBridge.prototype.connect = async function () {
    this.wantConnection = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    var token = this.client ? await this.client.getToken() : null;
    if (!token) { this._setStatus('no-token'); return; }
    this._token = token;
    if (!this.pairingCode) {
      try {
        var stored = await chrome.storage.local.get(['thinkiacPairingCode']);
        this.pairingCode = stored.thinkiacPairingCode || this._pairingCode();
        await chrome.storage.local.set({ thinkiacPairingCode: this.pairingCode });
      } catch (e) { this.pairingCode = this._pairingCode(); }
    }
    this._setStatus('connecting');
    var self = this;
    var ws;
    try { ws = new WebSocket(this.url); } catch (e) { this._scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = function () {
      self.reconnectAttempt = 0;
      // Auth pelo 1º frame: WebSocket no browser não aceita header
      // Authorization, por isso o Bearer vai no frame inicial, sobre wss.
      ws.send(JSON.stringify({ type: 'auth', token: self._token, pairingCode: self.pairingCode, client: 'thinkiac-chrome-extension/0.2.0' }));
      self._setStatus('connected');
    };
    ws.onmessage = function (ev) { self._onMessage(ev.data); };
    ws.onerror = function () { /* onclose trata do retry */ };
    ws.onclose = function () {
      self.ws = null; self.sessionId = null;
      if (self.wantConnection) { self._setStatus('disconnected'); self._scheduleReconnect(); }
      else self._setStatus('disconnected');
    };
  };

  ExtensionBridge.prototype.disconnect = function () {
    this.wantConnection = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.pendingApproval) { this.pendingApproval.resolve(false); this.pendingApproval = null; }
    try { if (this.ws) this.ws.close(); } catch (e) {}
    this.ws = null; this._setStatus('disconnected');
  };

  ExtensionBridge.prototype._scheduleReconnect = function () {
    var self = this;
    if (!this.wantConnection || this.reconnectTimer) return;
    var delay = BACKOFF[Math.min(this.reconnectAttempt, BACKOFF.length - 1)];
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(function () {
      self.reconnectTimer = null;
      if (self.wantConnection) self.connect();
    }, delay);
  };

  ExtensionBridge.prototype._send = function (obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  };

  // Aprovação de uma só vez, vinda do painel lateral.
  ExtensionBridge.prototype.approvePending = function (id, approved) {
    if (!this.pendingApproval || this.pendingApproval.id !== id) return false;
    var p = this.pendingApproval; this.pendingApproval = null;
    this._setStatus(this.ws ? 'connected' : 'disconnected');
    p.resolve(!!approved);
    return true;
  };

  ExtensionBridge.prototype._requestApproval = function (id, method, params) {
    var self = this;
    this._setStatus('awaiting-approval', { id: id, method: method });
    if (typeof this.onApprovalRequest === 'function') {
      try { this.onApprovalRequest({ id: id, method: method, params: params }); } catch (e) {}
    }
    return new Promise(function (resolve) {
      self.pendingApproval = { id: id, method: method, params: params, resolve: resolve };
    });
  };

  ExtensionBridge.prototype._onMessage = function (data) {
    var msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg && msg.type === 'session') { this.sessionId = msg.sessionId || null; return; }
    if (msg && msg.type === 'ping') { this._send({ type: 'pong' }); return; }
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return;
    var self = this;
    this._dispatch(msg.method, msg.params || {}, msg.id).then(function (result) {
      if (msg.id !== undefined && msg.id !== null) self._send({ jsonrpc: '2.0', id: msg.id, result: result });
    }).catch(function (e) {
      if (msg.id !== undefined && msg.id !== null) {
        self._send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String((e && e.message) || e) } });
      }
    });
  };

  ExtensionBridge.prototype._dispatch = async function (method, params, id) {
    // Só a aba ativa, e só dentro do grupo da ponte (fixado na 1ª chamada).
    var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    var tab = tabs && tabs[0];
    if (!tab) throw new Error('Nenhuma aba ativa.');
    if (this.bridgeGroupId === null) this.bridgeGroupId = (typeof tab.groupId === 'number' ? tab.groupId : -1);
    else if (tab.groupId !== this.bridgeGroupId) throw new Error('Fora do grupo de abas da ponte.');

    if (WRITABLE[method]) {
      var ok = await this._requestApproval(id, method, params);
      if (!ok) throw new Error('Ação negada pelo utilizador.');
    }
    var ex = this.executors;
    if (method === 'browser.navigate') {
      if (!ex.navigate) throw new Error('Executor navigate indisponível.');
      return await ex.navigate(tab, params);
    }
    if (method === 'browser.read_page') {
      if (!ex.readPage) throw new Error('Executor readPage indisponível.');
      return await ex.readPage(tab);
    }
    if (method === 'browser.click' || method === 'browser.type') {
      if (!ex.action) throw new Error('Executor action indisponível.');
      return await ex.action(tab, method === 'browser.click' ? 'click' : 'type', params);
    }
    if (method === 'browser.screenshot') {
      if (!ex.screenshot) throw new Error('Executor screenshot indisponível.');
      return await ex.screenshot(tab);
    }
    throw new Error('Método desconhecido: ' + method);
  };

  ExtensionBridge.prototype.getStatus = function () {
    return {
      status: this.status,
      sessionId: this.sessionId,
      sessionShort: this.sessionId ? String(this.sessionId).slice(0, 8) : null,
      pairingCode: this.pairingCode,
      url: this.url,
      pendingApproval: this.pendingApproval ? { id: this.pendingApproval.id, method: this.pendingApproval.method, params: this.pendingApproval.params } : null
    };
  };

  global.ExtensionBridge = ExtensionBridge;
})(typeof self !== 'undefined' ? self : globalThis);
