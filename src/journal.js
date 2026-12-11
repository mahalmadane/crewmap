// Annuler / rétablir les écritures de crewmap (⌘Z / ⇧⌘Z).
// Chaque action de l'interface (créer, modifier, supprimer, lier, coller…) devient une « opération » :
// la liste des fichiers touchés avec leur contenu avant et après, ou les déplacements faits.
// Annuler ne réécrit un fichier que s'il est encore exactement tel que crewmap l'a laissé : si Claude Code ou
// l'éditeur l'a changé depuis, l'annulation est refusée et rien n'est touché.
// Le journal vit en mémoire : il repart à zéro quand crewmap redémarre.
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, writeFile, rename, mkdir, stat, readdir, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const MAX = 50;
const als = new AsyncLocalStorage();
const stacks = { undo: [], redo: [] };

export class JournalError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}

const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const readOr = async (p) => { try { return await readFile(p, "utf8"); } catch { return null; } };
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** Exécute une action en enregistrant ses écritures ; l'opération est empilée si elle a changé quelque chose. */
export async function recorded(label, fn) {
  const op = { label, at: new Date().toISOString(), changes: [] };
  const result = await als.run(op, fn);
  if (result?.summary) op.label = String(result.summary).replace(/\.$/, "");
  if (op.changes.length) {
    stacks.undo.push(op);
    if (stacks.undo.length > MAX) stacks.undo.shift();
    stacks.redo.length = 0;
  }
  return result;
}

/** Appelé par les primitives d'écriture : un fichier passe de `before` (null = absent) à `after`. */
export function noteWrite(abs, before, after) {
  als.getStore()?.changes.push({ kind: "file", abs, before, after });
}
/** Appelé quand un fichier ou un dossier est déplacé (corbeille, mise en place d'une copie). */
export function noteMove(from, to) {
  als.getStore()?.changes.push({ kind: "move", from, to });
}

export function journalState() {
  return { undo: stacks.undo.map((o) => o.label).reverse(), redo: stacks.redo.map((o) => o.label).reverse() };
}

// Un changement « appliqué » est dans l'état after ; « défait », dans l'état before.
async function check(c, applied, root) {
  const name = c.abs ? c.abs.slice(root.length + 1) : c.to.slice(root.length + 1);
  if (c.kind === "file") {
    const want = applied ? c.after : c.before;
    const cur = await readOr(c.abs);
    if (cur !== want) throw new JournalError(`« ${name} » a été modifié depuis (dans l'éditeur ou par Claude Code) : rien n'a été annulé.`);
  } else {
    const [here, there] = applied ? [c.to, c.from] : [c.from, c.to];
    if (!(await exists(here)) || (await exists(there))) throw new JournalError(`« ${name} » a été déplacé ou recréé depuis : rien n'a été annulé.`);
  }
}

async function undoChange(c, root) {
  if (c.kind === "move") return rename(c.to, c.from);
  if (c.before !== null) return writeFile(c.abs, c.before);
  // Fichier créé par l'action : on le met de côté (pas d'effacement) pour pouvoir le rétablir.
  const park = join(root, ".claude", ".crewmap", "undo", `${stamp()}-${basename(c.abs)}`);
  await mkdir(dirname(park), { recursive: true });
  await rename(c.abs, park);
  c.parked = park;
  // Dossier de skill resté vide : on le retire aussi.
  try { if (!(await readdir(dirname(c.abs))).length) { await rmdir(dirname(c.abs)); c.dirRemoved = true; } } catch { /* ignoré */ }
}

async function redoChange(c) {
  if (c.kind === "move") return rename(c.from, c.to);
  if (c.dirRemoved) await mkdir(dirname(c.abs), { recursive: true });
  if (c.parked && (await exists(c.parked))) { await rename(c.parked, c.abs); c.parked = null; return; }
  await writeFile(c.abs, c.after);
}

/** Défait la dernière opération (ou la rétablit) ; vérifie tout avant de toucher à un fichier. */
export async function undo(root) {
  const op = stacks.undo.at(-1);
  if (!op) throw new JournalError("Rien à annuler.", 400);
  for (const c of op.changes) await check(c, true, root);
  for (const c of [...op.changes].reverse()) await undoChange(c, root);
  stacks.undo.pop();
  stacks.redo.push(op);
  return { summary: `Annulé : ${op.label}.`, ...journalState() };
}

export async function redo(root) {
  const op = stacks.redo.at(-1);
  if (!op) throw new JournalError("Rien à rétablir.", 400);
  for (const c of op.changes) {
    if (c.kind === "file" && c.parked) { if (!(await exists(c.parked)) || (await exists(c.abs))) throw new JournalError("Impossible de rétablir : le fichier a changé depuis."); continue; }
    await check(c, false, root);
  }
  for (const c of op.changes) await redoChange(c);
  stacks.redo.pop();
  stacks.undo.push(op);
  return { summary: `Rétabli : ${op.label}.`, ...journalState() };
}

/** Pour les tests. */
export function resetJournal() { stacks.undo.length = 0; stacks.redo.length = 0; }
