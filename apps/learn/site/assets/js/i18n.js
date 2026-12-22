/**
 * Every word the interface says, in French and English.
 *
 * Lesson content (titles, questions, scripts, exercises) comes from the API in
 * the chosen language; this file holds only the interface around it. Nothing
 * here promises income, success or a qualification.
 */

const STRINGS = {
  fr: {
    seriesTitle: "De la direction à la création",
    skip: "Aller au contenu",
    navLessons: "Les leçons",
    navProgress: "Ma progression",
    navSignIn: "Se connecter",
    navSignUp: "Créer un compte",
    navSignOut: "Se déconnecter",
    langSwitch: "English",
    langSwitchLabel: "Read in English",

    heroQuestion: "Qui veux-tu devenir ?",
    heroLead:
      "Six leçons courtes pour passer d'une direction personnelle à un premier projet testé dans la vraie vie. Chaque leçon se termine par un exercice écrit que tu fais pour toi.",
    heroStart: "Commencer la leçon 1, gratuite",
    heroContinue: "Reprendre où j'en étais",

    pathTitle: "Le parcours",
    pathIntro: "Les leçons se suivent : chacune s'appuie sur ce que tu as écrit dans la précédente.",
    pathEmpty:
      "Aucune leçon n'est encore publiée. Elles le seront dès que les scripts et les vidéos seront prêts.",
    free: "Gratuite",
    paid: "Programme complet",
    done: "Faite",
    locked: "Réservée au programme complet",
    open: "Ouvrir",

    honestTitle: "Ce que ce parcours n'est pas",
    honest: [
      "Ce n'est pas une promesse de revenus. Personne ne peut te la faire honnêtement.",
      "Ce n'est pas un diplôme ni une certification. C'est un travail que tu fais sur toi.",
      "Ce n'est pas une méthode secrète. Ce sont des questions simples, posées dans le bon ordre, et des exercices qui t'obligent à répondre par écrit.",
    ],

    accessTitle: "Accès",
    accessFree: "La leçon 1 et son exercice sont gratuits, avec ou sans compte. Un compte garde tes réponses.",
    accessPaid:
      "Les leçons 2 à 6 forment le programme complet. Il n'est pas encore en vente en ligne : l'accès est ouvert à la main, personne par personne.",
    accessContact: "Écrire à Yvana pour rejoindre le programme",

    signUpTitle: "Créer ton compte",
    signUpLead: "Ton compte garde tes réponses et ta progression. Personne d'autre ne les voit.",
    signInTitle: "Te connecter",
    email: "Adresse e-mail",
    fullName: "Ton nom (facultatif)",
    password: "Mot de passe",
    passwordHint: "Au moins 12 caractères.",
    signUpSubmit: "Créer mon compte",
    signInSubmit: "Me connecter",
    haveAccount: "Tu as déjà un compte ?",
    noAccount: "Pas encore de compte ?",
    otherOrg:
      "Tu es connecté avec un compte d'une autre organisation. Déconnecte-toi, puis connecte-toi avec ton compte du parcours.",

    lessonOf: (n, total) => `Leçon ${n} sur ${total}`,
    centralQuestion: "La question",
    objective: "Ce que vise la leçon",
    duration: "Durée",
    videoMissing: "La vidéo de cette leçon n'est pas encore en ligne. Le texte complet est ci-dessous.",
    videoLink: "Regarder la vidéo",
    scriptTitle: "Le texte de la leçon",
    lockedTitle: "Cette leçon fait partie du programme complet",
    lockedSignedOut: "Connecte-toi si tu as déjà accès.",
    exerciseTitle: "L'exercice",
    exerciseLead:
      "Réponds pour toi, honnêtement. Tu peux enregistrer à tout moment : chaque enregistrement est gardé, et la leçon compte comme faite quand toutes les conditions sont remplies.",
    exerciseSignedOut: "Crée un compte pour enregistrer tes réponses. Sans compte, rien n'est gardé.",
    save: "Enregistrer mes réponses",
    saving: "Enregistrement…",
    savedComplete: "Enregistré. Toutes les conditions sont remplies : la leçon est faite.",
    savedIncomplete: "Enregistré. Il reste ceci à compléter :",
    lastSaved: (when, rev) => `Dernier enregistrement : ${when} (version ${rev})`,
    addRow: "Ajouter une ligne",
    addEntry: "Ajouter",
    removeEntry: "Retirer",
    entry: (n) => `N° ${n}`,
    atLeastItems: (n) => `Au moins ${n}.`,
    atLeastSentences: (n) => `Au moins ${n} phrases.`,
    atLeastChars: (n) => `Au moins ${n} caractères.`,
    needsNumber: "Avec un nombre en chiffres.",
    optional: "Facultatif",
    yes: "Oui",
    no: "Non",
    nextLesson: "Leçon suivante",
    backToPath: "Retour au parcours",

    progressTitle: "Ta progression",
    progressCount: (done, total) => `${done} leçon${done > 1 ? "s" : ""} faite${done > 1 ? "s" : ""} sur ${total}`,
    progressNone: "Tu n'as encore terminé aucune leçon. Commence par la première.",

    notFound: "Cette page n'existe pas.",
    errorGeneric: "Quelque chose n'a pas fonctionné. Réessaie dans un instant.",
    errorOffline: "Le serveur ne répond pas. Vérifie ta connexion, puis réessaie.",
    errorEmailTaken: "Cette adresse a déjà un compte. Connecte-toi.",
    errorBadLogin: "Adresse ou mot de passe incorrect.",
    errorTooMany: "Trop d'essais. Attends une minute, puis réessaie.",
    errorInvalid: "Vérifie les champs : l'adresse doit être valide et le mot de passe faire au moins 12 caractères.",
    footer:
      "Un parcours d'Affriee Darele Yvana. Pas de promesse de revenus, pas de diplôme : des questions et du travail écrit.",
  },

  en: {
    seriesTitle: "From Direction to Creation",
    skip: "Skip to content",
    navLessons: "Lessons",
    navProgress: "My progress",
    navSignIn: "Sign in",
    navSignUp: "Create an account",
    navSignOut: "Sign out",
    langSwitch: "Français",
    langSwitchLabel: "Lire en français",

    heroQuestion: "Who do you want to become?",
    heroLead:
      "Six short lessons that take you from a personal direction to a first project tested in real life. Each lesson ends with a written exercise you do for yourself.",
    heroStart: "Start lesson 1, free",
    heroContinue: "Continue where I left off",

    pathTitle: "The path",
    pathIntro: "The lessons build on each other: each one uses what you wrote in the one before.",
    pathEmpty: "No lesson is published yet. They will be once the scripts and videos are ready.",
    free: "Free",
    paid: "Full programme",
    done: "Done",
    locked: "Part of the full programme",
    open: "Open",

    honestTitle: "What this is not",
    honest: [
      "It is not a promise of income. Nobody can honestly make you one.",
      "It is not a degree or a certification. It is work you do on yourself.",
      "It is not a secret method. It is simple questions, asked in the right order, and exercises that make you answer in writing.",
    ],

    accessTitle: "Access",
    accessFree: "Lesson 1 and its exercise are free, with or without an account. An account keeps your answers.",
    accessPaid:
      "Lessons 2 to 6 make up the full programme. It is not on sale online yet: access is opened by hand, one person at a time.",
    accessContact: "Write to Yvana to join the programme",

    signUpTitle: "Create your account",
    signUpLead: "Your account keeps your answers and your progress. Nobody else can see them.",
    signInTitle: "Sign in",
    email: "Email address",
    fullName: "Your name (optional)",
    password: "Password",
    passwordHint: "At least 12 characters.",
    signUpSubmit: "Create my account",
    signInSubmit: "Sign in",
    haveAccount: "Already have an account?",
    noAccount: "No account yet?",
    otherOrg:
      "You are signed in with an account from another organization. Sign out, then sign in with your course account.",

    lessonOf: (n, total) => `Lesson ${n} of ${total}`,
    centralQuestion: "The question",
    objective: "What the lesson aims for",
    duration: "Length",
    videoMissing: "This lesson's video is not online yet. The full text is below.",
    videoLink: "Watch the video",
    scriptTitle: "The lesson text",
    lockedTitle: "This lesson is part of the full programme",
    lockedSignedOut: "Sign in if you already have access.",
    exerciseTitle: "The exercise",
    exerciseLead:
      "Answer for yourself, honestly. You can save at any time: every save is kept, and the lesson counts as done once every condition is met.",
    exerciseSignedOut: "Create an account to save your answers. Without one, nothing is kept.",
    save: "Save my answers",
    saving: "Saving…",
    savedComplete: "Saved. Every condition is met: this lesson is done.",
    savedIncomplete: "Saved. Still to complete:",
    lastSaved: (when, rev) => `Last saved ${when} (version ${rev})`,
    addRow: "Add a line",
    addEntry: "Add",
    removeEntry: "Remove",
    entry: (n) => `No. ${n}`,
    atLeastItems: (n) => `At least ${n}.`,
    atLeastSentences: (n) => `At least ${n} sentences.`,
    atLeastChars: (n) => `At least ${n} characters.`,
    needsNumber: "Include a number in digits.",
    optional: "Optional",
    yes: "Yes",
    no: "No",
    nextLesson: "Next lesson",
    backToPath: "Back to the path",

    progressTitle: "Your progress",
    progressCount: (done, total) => `${done} of ${total} lesson${total > 1 ? "s" : ""} done`,
    progressNone: "You haven't finished a lesson yet. Start with the first one.",

    notFound: "This page doesn't exist.",
    errorGeneric: "Something didn't work. Try again in a moment.",
    errorOffline: "The server isn't answering. Check your connection, then try again.",
    errorEmailTaken: "That address already has an account. Sign in instead.",
    errorBadLogin: "Wrong email or password.",
    errorTooMany: "Too many attempts. Wait a minute, then try again.",
    errorInvalid: "Check the fields: the email must be valid and the password at least 12 characters.",
    footer: "A course by Affriee Darele Yvana. No promise of income, no degree: questions and written work.",
  },
};

const KEY = "dtc-locale";

export function getLocale() {
  const saved = localStorage.getItem(KEY);
  if (saved === "fr" || saved === "en") return saved;
  return navigator.language?.toLowerCase().startsWith("en") ? "en" : "fr";
}

export function setLocale(l) {
  localStorage.setItem(KEY, l);
}

export function t(key, ...args) {
  const v = STRINGS[getLocale()][key];
  return typeof v === "function" ? v(...args) : v;
}
