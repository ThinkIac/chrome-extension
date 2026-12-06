// Cliente ThinkIac Cloud (MCP Streamable HTTP) — Fase 1, só Cloud direto.
// O token vive em chrome.storage.local; nunca é colocado no código.
// Sem build, sem dependências. Carregado pelo service worker via importScripts.
(function (global) {
  'use strict';

  var DEFAULT_HOST = 'https://thinkiac.cloud';
  var TIMEOUT_MS = 30000;

  function ThinkIacClient(options) {
    options = options || {};
    this.host = options.host || DEFAULT_HOST;
    this.mcpPath = options.mcpPath || '/mcp';
  }

  ThinkIacClient.prototype.getToken = async function () {
    var data = await chrome.storage.local.get(['thinkiacToken']);
    return data.thinkiacToken || null;
  };

  ThinkIacClient.prototype.setToken = async function (token) {
    await chrome.storage.local.set({ thinkiacToken: String(token).trim() });
  };

  ThinkIacClient.prototype.clearToken = async function () {
    await chrome.storage.local.remove(['thinkiacToken']);
  };

  // Chamada JSON-RPC ao servidor MCP, com timeout. Não faz retry automático.
  ThinkIacClient.prototype.callMcp = async function (method, params) {
    var token = await this.getToken();
    if (!token) throw new Error('Sem token Cloud. Cola o token no painel lateral.');
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
    try {
      var res = await fetch(this.host + this.mcpPath, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: method, params: params || {} }),
        signal: controller.signal
      });
      if (res.status === 401) throw new Error('Token inválido ou expirado (401).');
      if (!res.ok) throw new Error('Cloud respondeu HTTP ' + res.status + '.');
      return await res.json();
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('Tempo limite (' + TIMEOUT_MS / 1000 + 's) ao falar com a Cloud.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  ThinkIacClient.prototype.listTools = async function () {
    var out = await this.callMcp('tools/list', {});
    return (out && out.result && out.result.tools) || [];
  };

  // Chama uma tool MCP por nome. O nome da tool de chat/LLM pode mudar
  // conforme o Runtime; ajusta-se em THINKIAC_CHAT_TOOL sem tocar o resto.
  ThinkIacClient.prototype.callTool = async function (name, args) {
    var out = await this.callMcp('tools/call', { name: name, arguments: args || {} });
    if (out && out.error) throw new Error('Tool ' + name + ': ' + (out.error.message || JSON.stringify(out.error)));
    var content = out && out.result && out.result.content;
    if (Array.isArray(content)) {
      return content.map(function (c) { return c.text || ''; }).join('\n').trim();
    }
    return JSON.stringify(out && out.result);
  };

  // MVP: pergunta ao agente com o contexto da página.
  // TODO(Fase 1 final): confirmar o nome exato da tool de chat no Runtime
  // (ex.: agent.call_llm / call_llm_agent) e fixar THINKIAC_CHAT_TOOL.
  ThinkIacClient.prototype.chat = async function (prompt, page) {
    var context = '';
    if (page) {
      context = '\n\n[Página atual]\nTítulo: ' + page.title + '\nURL: ' + page.url +
        (page.selectedText ? '\nTexto selecionado: ' + page.selectedText : '') +
        '\nConteúdo:\n' + (page.text || '').slice(0, 8000);
    }
    // Caminho preferido: tool de LLM do pacote agent, se existir.
    // Se falhar por tool desconhecida, devolve o erro legível em vez de inventar.
    return await this.callTool('agent.call_llm', { prompt: prompt + context });
  };

  // ---- Modo Local (stub, Fase V1) ----
  // TODO: ligar ao runtime local do Desktop (.exe) em localhost.
  // O Desktop expõe os perfis (nome, porta, estado); a extensão nunca
  // varre portas. Quando implementado, este cliente ganha host local
  // configurável (ex.: http://localhost:PORTA) e o mesmo callMcp.
  ThinkIacClient.prototype.localConfig = { enabled: false, port: null };

  global.ThinkIacClient = ThinkIacClient;
})(typeof self !== 'undefined' ? self : globalThis);
