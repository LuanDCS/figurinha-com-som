/* Escolhe o navegador do teste: Chrome, ou Firefox com --firefox. */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FIREFOX = process.argv.includes('--firefox');

export const NOME = FIREFOX ? 'firefox' : 'chrome';
export const posicionais = process.argv.slice(2).filter((a) => !a.startsWith('--'));
export const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Espera a imagem e o som baixados. O Firefox cria o arquivo vazio antes e escreve em um .part. */
export async function esperarBaixar(pasta, quantos) {
  let prontos = [];
  for (let i = 0; i < 60; i++) {
    await dormir(200);
    const nomes = readdirSync(pasta);
    prontos = nomes.filter((n) => /\.(webp|ogg)$/.test(n) && statSync(join(pasta, n)).size > 0);
    if (prontos.length >= quantos && !nomes.some((n) => /\.(part|crdownload)$/.test(n))) break;
  }
  return prontos;
}

export async function abrirNavegador(opcoes) {
  if (FIREFOX) return (await import('./firefox.mjs')).abrirFirefox(opcoes);
  return (await import('./chrome.mjs')).abrirChrome(opcoes);
}
