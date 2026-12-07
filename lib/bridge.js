// Ponte extensão <-> Runtime (Opção A, @stream — sem mudança no kernel).
// A extensão liga-se ao hub WebSocket JÁ EXISTENTE do Runtime, em /ws,
// canal 'browser-extension:link' (o kernel despacha cada frame para
// router_link, no pacote browser-extension). NÃO há endpoint /extension
// nem attachTransport: um segundo WebSocketServer na mesma porta
// entraria em conflito com o hub. Todos os frames levam
// channel: 'browser-extension:link', senão o router ignora-os.
// O servidor envia chamadas JSON-RPC (browser.*) e a ponte executa-as
// SÓ na aba ativa, SÓ no grupo de abas da ponte. Clicar/escrever exigem
// aprovação de uma só vez no painel lateral (por omissão: exigir).
// Sem build, sem dependências. Carregado pelo service worker via importScripts.
(function (global) {
  'use strict';

  var WS_BASE_URL = 'wss://thinkiac.cloud/ws';
  var CHANNEL = 'browser-extension:link';
  var BACKOFF = [1000, 2000, 4000, 8000, 16000, 30000];
  var WRITABLE = { 'browser.click': true, 'browser.type': true, 'page.click': true, 'page.type': true };

  function ExtensionBridge(options) {
    options = options || {};
    this.baseUrl = options.baseUrl || WS_BASE_URL;
    this.channel = CHANNEL;
    this.url = null; // calculado no connect(): base + ?session=ext-<id>
    this.extId = null; // id estável desta instalação, guardado em storage
    this.client = options.client || null; // ThinkIacClient, para o Bearer
    this.executors = options.executors || {}; // {navigate,readPage,click,type,screenshot}
    this.ws = null;
    this.status = 'disconnected'; // disconnected|connecting|connected|awaiting-approval|no-token|no-pairing-code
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

  ExtensionBridge.prototype.setPairingCode = async function (code) {
    // Código de 6 dígitos gerado pelo painel "Extensões conectadas".
    // Guardado em chrome.storage.local; lido de novo a cada connect().
    var clean = String(code || '').trim();
    if (!/^\d{6}$/.test(clean)) return false;
    this.pairingCode = clean;
    try { await chrome.storage.local.set({ thinkiacPairingCode: clean }); } catch (e) { return false; }
    return true;
  };

  ExtensionBridge.prototype._extId = async function () {
    // Id estável desta instalação: é a sessão que o hub /ws recebe na
    // query (?session=ext-<id>) e que a rota usa como sessionId do
    // registo. Gerado uma vez e guardado em chrome.storage.local.
    if (this.extId) return this.extId;
    try {
      var stored = await chrome.storage.local.get(['thinkiacExtId']);
      if (stored.thinkiacExtId) { this.extId = stored.thinkiacExtId; return this.extId; }
    } catch (e) {}
    this.extId = 'ext-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    try { await chrome.storage.local.set({ thinkiacExtId: this.extId }); } catch (e) {}
    return this.extId;
  };

  ExtensionBridge.prototype.connect = async function () {
    this.wantConnection = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    var token = this.client ? await this.client.getToken() : null;
    if (!token) { this._setStatus('no-token'); return; }
    this._token = token;
    var extId = await this._extId();
    this.url = this.baseUrl + '?session=' + encodeURIComponent(extId);
    // O código vem do painel "Extensões conectadas": o utilizador
    // digita-o no side panel. A extensão NUNCA gera o seu próprio
    // código. Lê-se do storage a cada connect() para nunca usar um
    // valor em cache já consumido no servidor (uso único).
    try {
      var stored = await chrome.storage.local.get(['thinkiacPairingCode']);
      this.pairingCode = stored.thinkiacPairingCode || null;
    } catch (e) { this.pairingCode = null; }
    if (!this.pairingCode || !/^\d{6}$/.test(this.pairingCode)) {
      this._setStatus('no-pairing-code');
      return;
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
      // O _send acrescenta o channel; a rota só aceita o frame de auth
      // com o código de pareamento (pairingCode).
      self._send({ type: 'auth', token: self._token, pairingCode: self.pairingCode, client: 'thinkiac-chrome-extension/0.3.0' });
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
    // Todos os frames levam channel: 'browser-extension:link' — a rota
    // @stream do kernel ignora frames sem o canal certo.
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      var out = { channel: CHANNEL };
      for (var k in obj) { if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k]; }
      if (!out.channel) out.channel = CHANNEL;
      this.ws.send(JSON.stringify(out));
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
    // O servidor envia os métodos internos page.* (ver METHOD_MAP no
    // pacote); aceitar também os nomes browser.* por compatibilidade.
    var m = (method && method.indexOf('page.') === 0) ? 'browser.' + method.slice(5) : method;
    // Só a aba ativa, e só dentro do grupo da ponte (fixado na 1ª chamada).
    var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    var tab = tabs && tabs[0];
    if (!tab) throw new Error('Nenhuma aba ativa.');
    if (this.bridgeGroupId === null) this.bridgeGroupId = (typeof tab.groupId === 'number' ? tab.groupId : -1);
    else if (tab.groupId !== this.bridgeGroupId) throw new Error('Fora do grupo de abas da ponte.');

    if (WRITABLE[m]) {
      var ok = await this._requestApproval(id, m, params);
      if (!ok) throw new Error('Ação negada pelo utilizador.');
    }
    var ex = this.executors;
    if (m === 'browser.navigate') {
      if (!ex.navigate) throw new Error('Executor navigate indisponível.');
      return await ex.navigate(tab, params);
    }
    if (m === 'browser.read_page') {
      if (!ex.readPage) throw new Error('Executor readPage indisponível.');
      return await ex.readPage(tab);
    }
    if (m === 'browser.click' || m === 'browser.type') {
      if (!ex.action) throw new Error('Executor action indisponível.');
      return await ex.action(tab, m === 'browser.click' ? 'click' : 'type', params);
    }
    if (m === 'browser.screenshot') {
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
      extId: this.extId,
      channel: CHANNEL,
      pairingCode: this.pairingCode,
      url: this.url,
      pendingApproval: this.pendingApproval ? { id: this.pendingApproval.id, method: this.pendingApproval.method, params: this.pendingApproval.params } : null
    };
  };

  global.ExtensionBridge = ExtensionBridge;
})(typeof self !== 'undefined' ? self : globalThis);
