// Content script: extrai o conteúdo da página atual.
// Segurança: nunca lê campos de senha nem valores de inputs de senha;
// o texto é truncado para não enviar páginas gigantes ao Runtime.
(function () {
  'use strict';

  // Evita registar o listener duas vezes quando o script é reinjetado.
  if (window.__thinkiacContentReady) return;
  window.__thinkiacContentReady = true;

  var MAX_TEXT = 12000;
  var MAX_LINKS = 50;

  function visibleText() {
    // Clona o body e remove o que nunca deve sair do Chrome.
    var clone = document.body.cloneNode(true);
    var selectors = 'script, style, noscript, iframe, svg, [type="password"], input[type="password"]';
    clone.querySelectorAll(selectors).forEach(function (el) { el.remove(); });
    // Remove também inputs em geral: valores digitados não são conteúdo da página.
    clone.querySelectorAll('input, textarea, select').forEach(function (el) { el.remove(); });
    var text = (clone.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    return text.slice(0, MAX_TEXT);
  }

  function extractPage() {
    var headings = Array.prototype.slice.call(document.querySelectorAll('h1, h2, h3'))
      .map(function (h) { return (h.innerText || '').trim(); })
      .filter(Boolean)
      .slice(0, 30);
    var links = Array.prototype.slice.call(document.querySelectorAll('a[href]'))
      .map(function (a) { return { text: (a.innerText || '').trim().slice(0, 80), href: a.href }; })
      .filter(function (l) { return l.text; })
      .slice(0, MAX_LINKS);
    var sel = '';
    try { sel = window.getSelection ? window.getSelection().toString().trim().slice(0, 4000) : ''; } catch (e) { sel = ''; }
    return {
      title: document.title || '',
      url: location.href,
      text: visibleText(),
      headings: headings,
      links: links,
      selectedText: sel
    };
  }

  // Executa uma ação vinda da ponte (só depois de aprovação no painel).
  // Segurança: nunca preenche nem lê campos de senha; seletor inválido
  // ou elemento não editável é erro, nunca tentativa noutro elemento.
  function executeAction(action) {
    action = action || {};
    if (!action.selector) throw new Error('executeAction precisa de selector.');
    var el = document.querySelector(action.selector);
    if (!el) throw new Error('Elemento não encontrado: ' + action.selector);
    if (el.matches && el.matches('input[type="password"], [type="password"]')) {
      throw new Error('Recusado: campo de senha.');
    }
    try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
    if (action.kind === 'click') {
      el.focus && el.focus();
      el.click();
      return { ok: true, kind: 'click', selector: action.selector, tag: el.tagName };
    }
    if (action.kind === 'type') {
      if (typeof action.text !== 'string') throw new Error('type precisa de text.');
      if (el.matches && (el.matches('input, textarea') || el.isContentEditable)) {
        if (el.type === 'password') throw new Error('Recusado: campo de senha.');
        // Setter nativo + eventos, para frameworks (React etc.) detetarem.
        var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value') ||
          Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
        if (setter && setter.set && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
          setter.set.call(el, action.text);
        } else if (el.isContentEditable) {
          el.textContent = action.text;
        } else {
          el.value = action.text;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, kind: 'type', selector: action.selector, tag: el.tagName, length: action.text.length };
      }
      throw new Error('Elemento não editável: ' + el.tagName);
    }
    throw new Error('Ação desconhecida: ' + action.kind);
  }

  chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    if (msg && msg.type === 'extractPage') {
      try {
        sendResponse(extractPage());
      } catch (e) {
        sendResponse({ error: String((e && e.message) || e) });
      }
    } else if (msg && msg.type === 'executeAction') {
      try {
        sendResponse(executeAction(msg.action));
      } catch (e) {
        sendResponse({ error: String((e && e.message) || e) });
      }
    }
    return false;
  });
})();
