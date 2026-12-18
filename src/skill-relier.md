---
name: crewmap-relier
description: "Comprend qui fait quoi parmi les agents, skills et serveurs MCP de ce dossier (et de ses sous-projets), puis les relie pour la carte crewmap : rôles, workflows, liens proposés avec une raison, et n'écrit que ce que l'utilisateur valide. À utiliser quand l'utilisateur demande de relier, organiser ou cartographier ses agents, ou de construire leurs workflows."
---
Tu relies les agents, les skills et les serveurs MCP de ce dossier pour la carte crewmap. Tu ne modifies rien sans
l'accord explicite de l'utilisateur dans cette conversation. Réponds dans la langue de l'utilisateur.

## 1. Lire tout

Lance :

```bash
{{CREWMAP}} --brief .
```

Tu obtiens du JSON :

- `projects` : la racine "" et chaque sous-projet ;
- `agents` : nom, projet, description, modèle, outils, skills, serveurs MCP, équipes, début du prompt ;
- `skills` et `mcp` : ce qui existe dans chaque projet ;
- `links` : les liens déjà écrits ;
- `suggestions` : noms d'agents cités dans le texte, repérés par crewmap ;
- `problems` : les fichiers que Claude Code ignorera ou lira mal.

Lis le fichier complet d'un agent ou d'une skill quand sa description ne suffit pas à comprendre son rôle.

## 2. Comprendre qui fait quoi

Avant de proposer quoi que ce soit, montre ce que tu as compris, par projet :

1. **Qui fait quoi** : un tableau `| Agent | Rôle (une phrase) | Skills et MCP utiles |`.
2. **Les workflows** : les enchaînements de travail que tu reconnais, par exemple
   `orchestrateur → frontend-coder → test-runner → reviewer`. Pour chacun, dis ce qui est déjà relié et ce qui manque.
   Un agent seul, sans place dans un workflow, est signalé comme tel : ne force pas de lien.
3. **Les problèmes** de `problems` qui empêchent un agent de marcher (champ manquant, outil `Agent` absent alors
   qu'il délègue) : signale-les, sans les corriger.

## 3. Proposer les liens

Cherche les liens qui manquent, seulement quand le rôle des agents le justifie :

- `calls` : un agent délègue à un autre (un chef d'équipe et ses membres, un coordinateur et les chefs).
- `next` : un agent passe la main à un autre une fois fini (le développeur, puis le testeur, puis le relecteur).
  C'est ce lien qui dessine un workflow sur la carte.
- `skill` : une skill sert clairement au travail d'un agent.
- `mcp` : un agent a besoin d'un serveur MCP du projet pour son travail.

Règles :

- Ne propose pas un lien qui existe déjà dans `links`.
- Une `suggestion` dont la phrase est négative (« ne parle jamais à… ») n'est pas un lien.
- Entre deux projets, propose un lien seulement si un agent en coordonne un autre ou dépend de son travail.
- `calls` et `next` ne servent qu'à la carte : Claude Code les ignore. Une `skill` est chargée dans le contexte de
  l'agent à chaque fois, et un `mcp` lui donne accès au serveur : dis-le, et ne les propose que s'ils servent vraiment
  à cet agent.
- Un agent qui doit déléguer (`calls`) a besoin de l'outil `Agent` dans ses `tools` pour le faire vraiment : si
  l'outil manque, dis-le dans la raison.
- Quand deux agents portent le même nom dans deux projets, désigne-les par leur identifiant (`nom@projet`).

Présente un tableau numéroté, groupé par projet puis par workflow :

| # | De | Vers | Type | Raison (une phrase) |

Puis demande lesquels écrire : « tous », une liste de numéros, ou « aucun ». Arrête-toi là et attends la réponse.

## 4. Écrire ce qui est validé

Pour chaque lien validé, et seulement ceux-là :

```bash
{{CREWMAP}} link <de> <vers> --type calls|next|skill|mcp --note "<raison courte>" --in .
```

La commande écrit le lien dans le frontmatter du bon agent, dans le bon projet, après une sauvegarde dans
`.claude/.crewmap/backups`. Si elle refuse un lien (agent introuvable, lien déjà là), dis-le et continue.
Ne modifie jamais les fichiers des agents à la main pour ajouter un lien.

À la fin, résume : liens écrits, liens refusés, workflows maintenant complets, et rappelle que la carte
(`{{CREWMAP}} .`) les affiche ; ⌘Z sur la carte annule une écriture.
