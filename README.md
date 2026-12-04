# PianoFX Studio — Apprentissage Piano (PWA)

> **Ouvrir l'application en ligne (HTTPS) :** **https://sanghugo02-ctrl.github.io/pianofx-studio/**

Application Web progressive (PWA) d'apprentissage du piano inspirée de l'esthétique sombre et lumineuse **Synthesia + PianoFX** (*Toms Mucenieks / Mariage d'Amour*), optimisée pour une tablette **Xiaomi Pad 6** (écran jusqu'à **144 Hz**, mode paysage plein écran) et un piano numérique **Roland FP-10** (USB-B ou Bluetooth MIDI).

---

## Fonctionnalités principales

- **Rendu néon haute fréquence (60–144 FPS)** : fond noir pur (`#000000`), barres rouge-corail incandescentes (`#FF2A4B`) avec cœur clair, ligne d'impact réactive à la **vélocité MIDI** (bloom additif sans `shadowBlur`) et système de particules ascendantes avec *object pool* sans garbage collection.
- **Mode Attente (Wait Mode)** : fige la partition au ras du clavier jusqu'à ce que toutes les notes de l'accord attendu (tolérance 60–120 ms) soient nouvellement enfoncées, tout en ignorant les touches maintenues depuis la note précédente.
- **3 modes de jeu** : **Attente** (défaut), **Démo** (défilement continu) et **Jeu Libre** (scène noire réactive au piano).
- **Connectivité Roland FP-10 complète** :
  - **USB MIDI** (reconnexion à chaud, filtrage *Active Sensing* `0xFE`).
  - **Bluetooth MIDI (BLE-MIDI 1.0)** avec décodage complet des paquets (*running status*, accords, *Note On vel=0*, pédale *Sustain CC 64*).
- **Confort de pratique** : 3 morceaux démo embarqués, import `.mid` (bouton ou glisser-déposer), **lecteur YouTube intégré + extracteur optique vidéo (`.mp4` / YouTube) → Mode Attente**, vitesse `25 % – 150 %`, boucle `A–B`, travail Main droite / Main gauche (point de séparation réglable), zoom auto sur les octaves du morceau, **Screen Wake Lock API** anti-mise en veille, et coupure automatique du synthé interne lors de la détection du piano.

---

## Ajouter une vidéo YouTube avec des touches qui défilent

### Méthode 1 — Directement sur la tablette (Lecteur YouTube intégré)
1. Appuie sur **`🎬 YouTube / Vidéo`** dans la barre supérieure.
2. Colle le lien YouTube dans l'onglet **« Lien YouTube (Lecteur direct) »** et clique sur **Ajouter & Ouvrir**.
3. Utilise **`📐 Calibrer`** pour ajuster la largeur, le centrage horizontal et masquer le clavier de la vidéo derrière ton clavier virtuel 88 touches réactif au Roland FP-10 (avec boucle `A–B` et vitesse réglable).

### Méthode 2 — Extraire les notes vers le Mode Attente (`.mp4` ou outil PC)
- **Dans l'application** : clique sur **`🎬 YouTube / Vidéo`** → onglet **« Convertir Vidéo → Mode Attente »**, choisis un fichier `.mp4`/`.webm`, place la ligne rouge juste au-dessus du clavier de la vidéo et lance l'extraction `.mid` (sauvegardée automatiquement dans la tablette).
- **Depuis ton PC en 1 commande (directement depuis une URL YouTube)** :
  ```bash
  npm run import-youtube -- "https://www.youtube.com/watch?v=..." --push
  ```
  Le script télécharge la vidéo en local, extrait les notes vers `public/songs/`, met à jour le catalogue et pousse sur GitHub Pages pour que le morceau apparaisse automatiquement sur ta Xiaomi Pad 6 en Mode Attente !

---

## 1. Tester en local

Prérequis : **Node.js 20+** et **npm**.

```bash
npm install
npm run dev
```

Ouvrez ensuite l'URL affichée (généralement `http://localhost:5173`) dans Google Chrome :
- **Sur PC** : testez avec les touches `Z–M` (Do4–Do5) et `Q–P` (Do5–Mi6), `Shift` pour la pédale de sustain, `Espace` pour Lire/Pause, ou cliquez sur les touches virtuelles.
- **Sur Windows/Mac avec le Roland FP-10 en USB** : branchez le câble USB-B vers USB-A/C, l'application détecte le FP-10 automatiquement et coupe le synthé interne pour éviter le double son.

Pour vérifier la compilation TypeScript et générer le build de production :

```bash
npm run build
```

---

## 2. Déployer gratuitement sur GitHub Pages (HTTPS)

> Chrome Android exige une connexion **HTTPS** pour autoriser l'API **Web Bluetooth MIDI** et l'installation complète de la PWA.

Un workflow GitHub Actions est déjà inclus dans [.github/workflows/deploy.yml](.github/workflows/deploy.yml) :

1. Créez un dépôt sur GitHub (ex. `pianofx-studio`) et poussez ce projet sur la branche `main` :
   ```bash
   git init
   git add .
   git commit -m "Initial commit: PianoFX Studio PWA"
   git branch -M main
   git remote add origin https://github.com/<votre-compte>/<votre-depot>.git
   git push -u origin main
   ```
2. Sur GitHub, ouvrez **Settings → Pages**.
3. Dans **Build and deployment → Source**, sélectionnez **GitHub Actions**.
4. Après ~1 minute, votre application est en ligne sur `https://<votre-compte>.github.io/<votre-depot>/`.

*(Grâce à `base: './'` dans `vite.config.ts`, tous les chemins fonctionnent automatiquement même en sous-dossier GitHub Pages.)*

---

## 3. Installer la PWA sur Xiaomi Pad 6 & connecter le Roland FP-10

### Installation sur la Xiaomi Pad 6
1. Ouvrez **Google Chrome** sur la Xiaomi Pad 6 et allez directement sur l'application (et **non** sur la page du dépôt `github.com`) : **https://sanghugo02-ctrl.github.io/pianofx-studio/**
2. Appuyez sur **`📲 Installer`** dans l'application, ou sur le menu **`⋮`** en haut à droite de Chrome → **« Ajouter à l'écran d'accueil »** → **« Installer »**.
3. Lancez **PianoFX** depuis l'écran d'accueil : la tablette s'ouvre en **mode paysage plein écran** sans barre d'adresse Chrome, et l'écran reste allumé grâce à la **Wake Lock API**.

### Connecter le Roland FP-10
- **Option A — Câble USB (recommandé, zéro latence)** : branchez un câble **USB-B vers USB-C** (ou adaptateur USB-C OTG) entre le FP-10 et la Xiaomi Pad 6. Chrome détecte le piano automatiquement (`Roland FP-10` en vert).
- **Option B — Bluetooth MIDI (sans fil)** :
  1. Allumez le Roland FP-10 et activez le Bluetooth/Localisation sur la Xiaomi Pad 6.
  2. Ne passez *pas* par les paramètres Bluetooth Android classiques : appuyez directement sur le bouton **`ᛒ BLE MIDI`** dans la barre de l'application et sélectionnez **`FP-10`** dans la fenêtre Chrome.
