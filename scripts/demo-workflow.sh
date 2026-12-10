#!/usr/bin/env bash
# Lance un petit workflow Claude Code dans ce projet pour le regarder en direct dans crewmap.
# L'orchestrateur délègue à teter-front, test-runner et reviewer. Aucun fichier n'est modifié :
# seuls la lecture, l'appel de sous-agents et « node --check » sont autorisés.
# Utilise ton propre Claude Code (et donc ton abonnement).
set -euo pipefail
cd "$(dirname "$0")/.."

TASK="Fais un contrôle qualité de test-site/ sans modifier aucun fichier.
Lance les sous-agents UN PAR UN, au premier plan (pas en arrière-plan), et attends le résultat de chacun avant le suivant.
1. Demande à teter-front de lister les éléments interactifs et les liens de test-site/index.html.
2. Demande à test-runner de vérifier la syntaxe de test-site/script.js avec « node --check test-site/script.js » et de résumer le résultat.
3. Demande à reviewer une revue courte de test-site/ (qualité, accessibilité).
Termine par un résumé en 5 lignes maximum."

exec claude -p "$TASK" \
  --agent orchestrateur \
  --allowedTools "Read" "Grep" "Glob" "Agent" "Bash(node --check:*)"
