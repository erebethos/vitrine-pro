import { mkdtemp, writeFile, readFile, chmod, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { site } from '../site.config.mjs';

export function deploymentPlan(env) {
  const user = env.O2_SSH_USER;
  const destination = env.O2_DEPLOY_PATH?.replace(/\/+$/, '');
  if (!user || !/^[a-z0-9_]{1,32}$/.test(user)) throw new Error('O2_SSH_USER: identifiant cPanel requis.');
  if (!destination || !/^\/[a-zA-Z0-9_./-]+$/.test(destination) || posix.normalize(destination) !== destination) throw new Error('O2_DEPLOY_PATH: chemin absolu normalisé requis.');
  if (!destination.startsWith(`/home/${user}/`) || posix.basename(destination) !== site.documentRootName) {
    throw new Error(`O2_DEPLOY_PATH doit viser le dossier dédié ${site.documentRootName} dans le compte cPanel.`);
  }
  const revision = env.GITHUB_SHA;
  if (!revision || !/^[a-f0-9]{40}$/.test(revision)) throw new Error('GITHUB_SHA: révision Git complète requise.');
  return { user, destination, revision, server: site.o2Server, backup: `/home/${user}/.portfolio-backups/${revision}`, origin: site.publicOrigin };
}

async function run(command, args, signal, input) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'], signal, timeout: 180000 });
    if (input !== undefined) { child.stdin.on('error', reject); child.stdin.end(input); }
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command}: échec (${code}).`)));
  });
}

async function requestJson(url, options = {}) {
  const target = new URL(url);
  let response;
  try {
    response = await fetch(url, { ...options, redirect: 'error', signal: options.signal || AbortSignal.timeout(45000) });
  } catch (error) {
    // Do not log headers, credentials, query parameters or response bodies.
    const code = error.cause?.code || error.name || 'NETWORK_ERROR';
    throw new Error(`HTTPS ${target.host}${target.pathname}: ${code}.`);
  }
  if (!response.ok) throw new Error(`HTTPS ${target.host}${target.pathname}: statut ${response.status}.`);
  return response.json();
}

export async function deploy(env = process.env) {
  const plan = deploymentPlan(env);
  for (const key of ['O2_CPANEL_TOKEN', 'O2_SSH_PRIVATE_KEY', 'O2_SSH_KNOWN_HOSTS']) {
    if (!env[key]?.trim()) throw new Error(`Secret GitHub manquant : ${key}`);
  }
  if (!env.O2_SSH_PRIVATE_KEY.includes('PRIVATE KEY')) throw new Error('Clé SSH privée non reconnue.');
  await access(new URL('../dist/en/index.html', import.meta.url));
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let temporary;
  let runnerIp;
  let attemptedWhitelist = false;
  let existingDirections = new Set();
  const api = async (operation, params = {}, cleanup = false) => {
    const url = new URL(`https://${plan.server}:2083/execute/SshWhitelist/${operation}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
    const data = await requestJson(url, {
      headers: { Authorization: `cpanel ${plan.user}:${env.O2_CPANEL_TOKEN}` },
      signal: cleanup ? AbortSignal.timeout(45000) : AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
    });
    if (data.status !== 1 || data.errors?.length) throw new Error(`o2switch SshWhitelist/${operation}: opération non confirmée.`);
    return data.data;
  };
  try {
    console.log('Déploiement : identification IPv4 du runner.');
    const ip = await requestJson('https://api4.ipify.org?format=json', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
    if (isIP(ip.ip) !== 4) throw new Error('Adresse IPv4 du runner non disponible.');
    runnerIp = ip.ip;
    console.log('Déploiement : lecture de la liste blanche SSH.');
    const previous = await api('list');
    if (!Array.isArray(previous?.list)) throw new Error('Liste blanche o2switch non lisible.');
    existingDirections = new Set(previous.list.filter(item => item.address === runnerIp && Number(item.port) === 22).map(item => item.direction));
    if (!existingDirections.has('in') || !existingDirections.has('out')) {
      attemptedWhitelist = true;
      console.log('Déploiement : autorisation temporaire SSH.');
      await api('add', { address: runnerIp, port: 22 });
    }
    // Keep pre-existing entries: cleanup only removes directions added by this run.
    const confirmed = await api('list');
    if (!confirmed?.list?.some(item => item.address === runnerIp && Number(item.port) === 22 && item.direction === 'in')) throw new Error('Accès SSH du runner non confirmé.');
    temporary = await mkdtemp(join(tmpdir(), 'portfolio-deploy-'));
    await chmod(temporary, 0o700);
    const identity = join(temporary, 'identity');
    const knownHosts = join(temporary, 'known_hosts');
    await writeFile(identity, `${env.O2_SSH_PRIVATE_KEY.trim()}\n`, { mode: 0o600 });
    await writeFile(knownHosts, `${env.O2_SSH_KNOWN_HOSTS.trim()}\n`, { mode: 0o600 });
    const options = ['-i', identity, '-o', `UserKnownHostsFile=${knownHosts}`, '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=20'];
    const remote = `${plan.user}@${plan.server}`;
    // Path and username have been restricted above; never deploy to the home or main web root.
    const command = `mkdir -p -- '${plan.destination}' && test "$(readlink -f -- '${plan.destination}')" = '${plan.destination}' && mkdir -p -- '${plan.backup}'`;
    console.log('Déploiement : connexion SSH et vérification du dossier.');
    await run('ssh', [...options, remote, command], controller.signal);
    if ((env.O2_SITE_MODE || site.publicationMode) !== 'withdrawn') {
      throw new Error('Public portfolio publishing is retired; use the migration branch for a new domain.');
    }
    console.log('Retrait : mise hors ligne des fichiers et audit des racines publiques.');
    const inventory = await requestJson(`https://${plan.server}:2083/execute/DomainInfo/domains_data?format=list`, {
      headers: { Authorization: `cpanel ${plan.user}:${env.O2_CPANEL_TOKEN}` },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
    });
    const inventoryResult = inventory.result || inventory;
    if (inventoryResult.status !== 1) throw new Error('Inventaire des domaines cPanel non confirme.');
    const script = await readFile(new URL('./retire-public-portfolio.py', import.meta.url), 'utf8');
    const assignment = `HOSTING_INVENTORY = json.loads(${JSON.stringify(JSON.stringify(inventory))})\n`;
    const source = script.replace("MARKER = '# portfolio-withdrawn'", `${assignment}MARKER = '# portfolio-withdrawn'`);
    const hashes = [];
    for (const asset of ['portrait.png', 'ccst-networking.png', 'cv/CV_Francois_de_Gennaro_FR.pdf', 'cv/CV_Francois_de_Gennaro_EN.pdf']) {
      const { createHash } = await import('node:crypto');
      hashes.push(createHash('sha256').update(await readFile(new URL(`../dist/assets/${asset}`, import.meta.url))).digest('hex'));
    }
    const withdrawal = `python3 - --destination '${plan.destination}' --revision '${plan.revision}' --known-hashes '${hashes.join(',')}'`;
    await run('ssh', [...options, remote, withdrawal], controller.signal, source);
    for (const path of ['/', '/en/', '/assets/portrait.png', '/assets/cv/CV_Francois_de_Gennaro_FR.pdf', '/assets/cv/CV_Francois_de_Gennaro_EN.pdf', '/assets/content.mjs', '/deployment.json']) {
      const response = await fetch(`${plan.origin}${path}`, { redirect: 'manual', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
      if (response.status !== 410) throw new Error(`Retrait non confirme : ${path} (${response.status}).`);
      if (!response.headers.get('x-robots-tag')?.includes('noindex')) throw new Error(`Desindexation absente : ${path}.`);
      const body = await response.text();
      if (/gennaro|fran[cç]ois|erebethos|mailbox|linkedin|credly/i.test(body)) throw new Error(`Donnee personnelle encore presente : ${path}.`);
    }
    const main = await fetch('https://jobandjudith.com/', { signal: AbortSignal.timeout(20000) });
    if (!main.ok || !/JOB.*JUDITH/i.test(await main.text())) throw new Error('Site principal a verifier apres retrait.');
    console.log('Retrait HTTPS confirme : anciennes pages et fichiers en 410 ; site principal accessible.');
  } finally {
    let cleanupFailed = false;
    if (attemptedWhitelist && runnerIp) {
      for (const direction of ['in', 'out']) if (!existingDirections.has(direction)) {
        try { await api('remove', { address: runnerIp, port: 22, direction }, true); }
        catch { console.error(`Nettoyage de la direction ${direction} non confirmé. Vérifier l’exception SSH du runner dans cPanel.`); cleanupFailed = true; }
      }
    }
    if (temporary) await rm(temporary, { recursive: true, force: true });
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
    if (cleanupFailed) throw new Error('Publication terminée ou interrompue ; nettoyage de l’exception SSH à vérifier.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.includes('--plan')) {
    try { console.log(JSON.stringify(deploymentPlan(process.env), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  } else {
    deploy().catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
