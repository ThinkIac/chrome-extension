# ThinkIac for Chrome — MVP (Fase 1, só Cloud direto)

Cliente fino do ThinkIac no Chrome (Manifest V3, sem build, sem dependências).
O cérebro continua no Runtime; a extensão só dá olhos (ler a página) e voz
(chat no painel lateral) dentro do Chrome do utilizador.

## O que funciona (Fase 1)

- Painel lateral com chat, título/URL da aba atual e botões "Ler esta página"
  e "Resumir esta página".
- `content.js` extrai título, URL, texto visível (truncado a 12 000 caracteres),
  títulos, links e texto selecionado. **Nunca lê campos de senha nem valores
  de inputs** — são removidos antes da extração.
- `background.js` (service worker) injeta o content script só na aba ativa
  (`activeTab`), sem `host_permissions` amplas.
- `lib/thinkiac-client.js` fala com a Cloud por MCP Streamable HTTP
  (`POST https://thinkiac.cloud/mcp`, Bearer do `chrome.storage.local`),
  com timeout de 30 s e erros legíveis (sem token, 401, timeout).
- Seletor de ligação: Cloud fixo; Local desativado com "em breve via Desktop".

## Ponte WebSocket (V1, cliente pronto, servidor stub)

`lib/bridge.js` + `background.js` abrem `wss://thinkiac.cloud/extension`
com reconnect e backoff (1s, 2s, 4s, 8s, 16s, 30s). O servidor ainda
**não** implementa este endpoint — é um stub do lado do servidor, num
pacote/repo separado (ver abaixo). Sem o servidor, a ponte fica em
`disconnected` e tenta reconectar; o chat MCP da Fase 1 continua a funcionar.

### Formato das mensagens

Cliente → servidor, logo após abrir (WebSocket no browser não aceita
header `Authorization`, por isso o Bearer vai no 1º frame, sobre `wss`):

```json
{"type": "auth", "token": "<Bearer>", "pairingCode": "ABC123", "client": "thinkiac-chrome-extension/0.2.0"}
```

Servidor → cliente, chamada JSON-RPC 2.0; cliente responde com `result`
ou `error` com o mesmo `id`:

```json
{"jsonrpc": "2.0", "id": 7, "method": "browser.navigate", "params": {"url": "https://example.com"}}
{"jsonrpc": "2.0", "id": 7, "result": {"ok": true, "tabId": 1, "url": "https://example.com"}}
```

Métodos suportados: `browser.navigate`, `browser.read_page`,
`browser.click`, `browser.type`, `browser.screenshot`. O servidor pode
ainda enviar `{"type": "session", "sessionId": "..."}` e `{"type": "ping"}`.

### Pareamento

A extensão gera um código de 6 caracteres (guardado em
`chrome.storage.local`), mostra-o no painel e envia-o no `auth`. O
utilizador confirma esse código no painel "Extensões conectadas" do
workspace, que valida o pareamento no servidor.

### Limites de segurança

- Só a aba ativa, só no grupo de abas da ponte (fixado na 1ª chamada;
  chamada noutro grupo é recusada).
- `browser.click` e `browser.type` exigem aprovação de 1 vez no painel
  lateral (por omissão: exigir). Sem aprovar, a chamada devolve erro.
- `content.js` nunca preenche nem lê campos de senha; o seletor tem de
  ser CSS válido e o elemento tem de existir e ser editável (para `type`).
- `browser.screenshot` devolve um `dataUrl` PNG da aba visível.
- O token nunca sai do Chrome exceto no frame `auth` sobre `wss` para
  `thinkiac.cloud`.

### Pacote do servidor (repo separado)

O lado do servidor — pacote `browser-extension`/`extension-bridge` com as
tools `browser.*`, o endpoint `/extension`, o registo de sessões e o painel
"Extensões conectadas" — vive num repositório separado do ThinkIac, não
nesta extensão. Esta extensão é o repo `ThinkIac/chrome-extension`.

## O que NÃO está implementado

- Servidor da ponte (`wss://thinkiac.cloud/extension`) — stub.
- Modo Local via Desktop `.exe` (V1) — só existe o stub `localConfig` em
  `lib/thinkiac-client.js` com TODO.
- Cloud via `.exe` (proxy sem token na extensão) — modo 2 do plano.
- Watchers, flows a partir da página.
- O nome exato da tool de chat está como `agent.call_llm` com TODO no
  `chat()` — confirmar no Runtime antes do primeiro teste real.

## Arquitetura (resumo dos 3 modos do plano)

| Modo | Ligação | Estado |
| --- | --- | --- |
| 1. Local, via .exe | `localhost:<porta do perfil>` | Stub |
| 2. Cloud, via .exe | Desktop repassa p/ `thinkiac.cloud` | Por fazer |
| 3. Cloud direto, sem .exe | Extensão → `thinkiac.cloud/mcp` | **MVP (este)** |

## Setup (testar localmente)

1. Chrome 137+ no computador (não funciona no Chrome de telemóvel/iPad).
2. Abrir `chrome://extensions`, ligar "Developer mode", "Load unpacked" e
   escolher esta pasta.
3. Clicar no ícone da extensão (ou `Alt+Shift+C`) para abrir o painel lateral.
4. Colar o token Cloud no campo "Token Cloud" e clicar "Guardar token".
   O token fica só em `chrome.storage.local` deste Chrome; não vai para o repo.
5. Abrir uma página qualquer, clicar "Ler esta página" e depois
   "Resumir esta página" (ou escrever uma pergunta no chat).

## Testar

```bash
node --check background.js
node --check content.js
node --check sidepanel.js
node --check lib/thinkiac-client.js
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8')); console.log('manifest OK')"
```

Teste manual: numa página pública, "Resumir esta página" deve devolver um
resumo com o contexto da página. Sem token, o painel deve mostrar o erro
"Sem token Cloud" em vez de falhar em silêncio.

## Estrutura

```
manifest.json          MV3, permissões mínimas
sidepanel.html / .js   UI do painel lateral + estado da ponte e aprovação
background.js          service worker: aba ativa, injeção, ponte (dono)
content.js             extração da página + executeAction (sem senhas)
lib/thinkiac-client.js Cliente MCP Cloud + stub Local
lib/bridge.js          WebSocket p/ wss://thinkiac.cloud/extension (stub srv)
README.md              este ficheiro
.gitignore
```

Plano completo (mapeamento Muse 24 capacidades + 16 elementos de UI):
`~/workspace/your_files/thinkiac-chrome-extension-plan/thinkiac-chrome-extension-plan.pdf`
