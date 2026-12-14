---
name: crewmap-relier
description: "Relie entre eux les agents et les skills de ce dossier (et de ses sous-projets) pour la carte crewmap : lit tout, propose les liens avec une raison, puis écrit seulement ceux que l'utilisateur valide. À utiliser quand l'utilisateur demande de relier, organiser ou cartographier ses agents."
---
Tu relies les agents et les skills de ce dossier pour la carte crewmap. Tu ne modifies rien sans l'accord
explicite de l'utilisateur dans cette conversation.

## 1. Lire tout

Lance :

```bash
{{CREWMAP}} --brief .
```

Tu obtiens du JSON : `projects` (la racine "" et chaque sous-projet), `agents` (nom, projet, description,
outils, skills, liens déjà écrits, début du prompt), `skills`, `links` (liens déjà écrits) et `suggestions`
(noms d'agents cités dans le texte, repérés par crewmap). Lis aussi le fichier complet d'un agent quand sa
description ne suffit pas à comprendre son rôle.

## 2. Proposer

Cherche les liens qui manquent, seulement quand le rôle des agents le justifie :

- `calls` : un agent délègue à un autre (un chef d'équipe et ses membres, un coordinateur et les chefs).
- `next` : un agent passe la main à un autre une fois fini (le développeur, puis le testeur, puis le relecteur).
- `skill` : une skill sert clairement au travail d'un agent.

Règles :

- Ne propose pas un lien qui existe déjà dans `links`.
- Une `suggestion` dont la phrase est négative (« ne parle jamais à… ») n'est pas un lien.
- Entre deux projets, propose un lien seulement si un agent en coordonne un autre ou dépend de son travail.
- `calls` et `next` ne servent qu'à la carte : Claude Code les ignore. Une `skill`, elle, est chargée dans le
  contexte de l'agent à chaque fois : dis-le, et ne la propose que si elle sert vraiment à cet agent.
- Quand deux agents portent le même nom dans deux projets, désigne-les par leur identifiant (`nom@projet`).

Présente un tableau numéroté, groupé par projet :

| # | De | Vers | Type | Raison (une phrase) |

Puis demande lesquels écrire : « tous », une liste de numéros, ou « aucun ». Arrête-toi là et attends la réponse.

## 3. Écrire ce qui est validé

Pour chaque lien validé, et seulement ceux-là :

```bash
{{CREWMAP}} link <de> <vers> --type calls|next|skill --note "<raison courte>" --in .
```

La commande écrit le lien dans le frontmatter du bon agent, dans le bon projet, après une sauvegarde dans
`.claude/.crewmap/backups`. Si elle refuse un lien (agent introuvable, lien déjà là), dis-le et continue.
Ne modifie jamais les fichiers des agents à la main pour ajouter un lien.

À la fin, résume : liens écrits, liens refusés, et rappelle que la carte (`{{CREWMAP}} .`) les affiche.
