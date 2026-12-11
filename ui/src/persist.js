// État de l'interface gardé dans le navigateur (localStorage) : il survit à « Actualiser » et à la fermeture
// de l'onglet. Rien n'est envoyé au serveur ni écrit dans le projet.
import { useCallback, useEffect, useState } from "react";

const load = (key, init) => {
  const fallback = () => (typeof init === "function" ? init() : init);
  if (!key) return fallback();
  try { const v = localStorage.getItem(key); return v == null ? fallback() : JSON.parse(v); } catch { return fallback(); }
};

/**
 * Comme useState, mais la valeur est relue et enregistrée sous `key`.
 * Si `key` change (projet chargé après coup), la valeur de la nouvelle clé est relue.
 * `key` vide : simple état, non enregistré.
 */
export function usePersist(key, init) {
  const [box, setBox] = useState(() => ({ k: key, v: load(key, init) }));
  let current = box;
  if (box.k !== key) { current = { k: key, v: load(key, init) }; setBox(current); }
  const set = useCallback((upd) => setBox((b) => ({ k: b.k, v: typeof upd === "function" ? upd(b.v) : upd })), []);
  useEffect(() => {
    if (!box.k) return;
    try { localStorage.setItem(box.k, JSON.stringify(box.v)); } catch { /* stockage plein ou refusé */ }
  }, [box]);
  return [current.v, set];
}

/** Brouillon d'un éditeur : lu, écrit et effacé à la main (il dépend du fichier chargé). */
export const draft = {
  read: (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  write: (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignoré */ } },
  clear: (key) => localStorage.removeItem(key),
};
