/*
 * Spoločné nastavenia aplikácie.
 */

// základ URL REST servera s článkami a komentármi
export const urlBase = "https://wt.kpi.fei.tuke.sk/api";

// počet článkov na jednu stránku zoznamu
export const articlesPerPage = 20;

// počet komentárov na jednu stránku pod článkom
export const commentsPerPage = 10;

// vlastné kľúčové slovo, ktoré sa automaticky pridá každému novému článku;
// podľa neho sa zo servera sťahujú len články tohto blogu (pri zobrazení a editácii je skryté)
export const blogTag = "svetSmartfonovMK";

// client ID pre Google prihlasovanie (z príkladov k prednáške 10)
export const googleClientId = "1029678842004-cgp7r7hb11lbl8qm0t5cg7576944sea5.apps.googleusercontent.com";
