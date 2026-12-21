/*
 * Cliente mínimo do WebDriver BiDi do Firefox, sem dependências, com a mesma
 * cara do chrome.mjs. Abre o Firefox com um perfil temporário, sem som e sem janela.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CAMINHOS = [
  process.env.FIREFOX,
  'C:/Program Files/Mozilla Firefox/firefox.exe',
  'C:/Program Files (x86)/Mozilla Firefox/firefox.exe',
  'C:/Program Files/Firefox Developer Edition/firefox.exe',
].filter(Boolean);

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

const PREFERENCIAS = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.aboutwelcome.enabled': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'app.update.disabledForTesting': true,
  'media.volume_scale': '0.0',
  // Sem isto, cada .webp baixado abre em uma aba na frente da que está sendo testada.
  'browser.download.viewableInternally.enabledTypes': '',
  // Nem os relatórios que o próprio WhatsApp manda: nos testes, nada sai.
  'network.dns.localDomains': 'crashlogs.whatsapp.net,dit.whatsapp.net',
};

/** O formato em que o BiDi devolve valores -> valor comum. */
function valorDe(r) {
  if (r.type === 'array') return r.value.map(valorDe);
  if (r.type === 'object') return Object.fromEntries(r.value.map(([k, v]) => [typeof k === 'string' ? k : valorDe(k), valorDe(v)]));
  if (r.type === 'number' && typeof r.value === 'string') return Number(r.value);
  return r.value;
}

export async function abrirFirefox({ visivel = false } = {}) {
  const exe = CAMINHOS.find((c) => existsSync(c));
  if (!exe) throw new Error('Não achei o Firefox. Aponte o firefox.exe na variável FIREFOX.');
  const perfil = mkdtempSync(join(tmpdir(), 'figsom-'));
  writeFileSync(
    join(perfil, 'user.js'),
    Object.entries(PREFERENCIAS).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});\n`).join(''),
  );
  const processo = spawn(
    exe,
    [...(visivel ? [] : ['-headless']), '-no-remote', '-wait-for-browser', '-profile', perfil, '--remote-debugging-port', '0', 'about:blank'],
    { stdio: 'ignore', env: { ...process.env, MOZ_HEADLESS_WIDTH: '1280', MOZ_HEADLESS_HEIGHT: '945', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } },
  );

  const anuncio = join(perfil, 'WebDriverBiDiServer.json');
  let onde;
  for (let i = 0; i < 150 && !onde; i++) {
    await dormir(200);
    try {
      onde = JSON.parse(readFileSync(anuncio, 'utf8'));
    } catch {
      // ainda abrindo
    }
  }
  if (!onde) throw new Error('O Firefox não abriu.');
  const tomada = new WebSocket(`ws://${onde.ws_host}:${onde.ws_port}/session`);
  await new Promise((ok, erro) => {
    tomada.addEventListener('open', ok, { once: true });
    tomada.addEventListener('error', () => erro(new Error('O Firefox recusou a conexão.')), { once: true });
  });

  let numero = 0;
  const esperando = new Map();
  const ouvintes = new Set();
  tomada.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.id && esperando.has(m.id)) {
      const { ok, erro, metodo } = esperando.get(m.id);
      esperando.delete(m.id);
      if (m.type === 'error') erro(new Error(`${metodo}: ${m.message}`));
      else ok(m.result);
    } else for (const o of ouvintes) o(m);
  });
  const enviar = (metodo, params = {}) =>
    new Promise((ok, erro) => {
      const id = ++numero;
      esperando.set(id, { ok, erro, metodo });
      tomada.send(JSON.stringify({ id, method: metodo, params }));
    });

  await enviar('session.new', { capabilities: {} });
  await enviar('session.subscribe', { events: ['log.entryAdded'] });

  const rodar = async (context, expressao, gesto = true) => {
    const r = await enviar('script.evaluate', { expression: expressao, target: { context }, awaitPromise: true, userActivation: gesto });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result;
  };

  return {
    nome: 'Firefox',
    enviar,
    async carregarExtensao(pasta) {
      await enviar('webExtension.install', { extensionData: { type: 'path', path: pasta } });
    },
    async baixarEm(pasta) {
      await enviar('browser.setDownloadBehavior', { downloadBehavior: { type: 'allowed', destinationFolder: pasta } });
    },
    async aba() {
      const { context } = await enviar('browsingContext.create', { type: 'tab' });
      const aba = {
        mensagens: [],
        async irPara(url) {
          await enviar('browsingContext.navigate', { context, url, wait: 'none' });
        },
        async avaliar(expressao, { gesto = true } = {}) {
          return valorDe(await rodar(context, expressao, gesto));
        },
        async esperar(expressao, ms = 20000, nome = expressao) {
          const ate = Date.now() + ms;
          for (;;) {
            let v;
            try {
              v = await aba.avaliar(expressao);
            } catch {
              v = undefined; // a página ainda está carregando
            }
            if (v) return v;
            if (Date.now() > ate) throw new Error(`Passou do tempo esperando: ${nome}`);
            await dormir(120);
          }
        },
        async porArquivo(expressao, arquivo) {
          const { sharedId } = await rodar(context, expressao);
          await enviar('input.setFiles', { context, element: { sharedId }, files: [arquivo] });
        },
        async arrastar(x, y, dx) {
          const andar = Array.from({ length: 6 }, (_, i) => ({ type: 'pointerMove', x: Math.round(x + (dx * (i + 1)) / 6), y: Math.round(y), duration: 16 }));
          await enviar('input.performActions', {
            context,
            actions: [
              {
                type: 'pointer',
                id: 'mouse',
                actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, ...andar, { type: 'pointerUp', button: 0 }],
              },
            ],
          });
        },
        async foto(caminho, recorte) {
          const { data } = await enviar('browsingContext.captureScreenshot', { context, ...(recorte && { clip: { type: 'box', ...recorte } }) });
          writeFileSync(caminho, Buffer.from(data, 'base64'));
        },
        /** Os erros da extensão não passam pela página: ficam no console do navegador. */
        async lerConsole() {
          const { contexts } = await enviar('browsingContext.getTree', { 'moz:scope': 'chrome' });
          const erros = valorDe(
            await rodar(
              contexts[0].context,
              `Services.console.getMessageArray().filter((m) => m instanceof Ci.nsIScriptError).map((m) => [m.flags & 1 ? 'warning' : 'error', m.errorMessage + ' ' + m.sourceName + ':' + m.lineNumber])`,
            ),
          );
          return [...aba.mensagens, ...erros];
        },
      };
      ouvintes.add((m) => {
        if (m.method !== 'log.entryAdded' || m.params.source?.context !== context) return;
        aba.mensagens.push([m.params.level === 'warn' ? 'warning' : m.params.level, m.params.text ?? '']);
      });
      return aba;
    },
    async fechar() {
      await Promise.race([enviar('browser.close').catch(() => {}), dormir(4000)]);
      await new Promise((ok) => {
        if (processo.exitCode !== null) return ok();
        processo.once('exit', ok);
        setTimeout(ok, 4000);
      });
      processo.kill();
      for (let i = 0; i < 10; i++) {
        try {
          rmSync(perfil, { recursive: true, force: true });
          break;
        } catch {
          await dormir(300);
        }
      }
    },
  };
}
