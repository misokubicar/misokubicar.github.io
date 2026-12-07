/*
 * Prihlasovanie cez Google (Google Identity Services, podľa prednášky 10).
 * Po prihlásení sa celé meno (a e-mail) používateľa automaticky doplní do polí formulárov
 * označených atribútom data-signed-user="name" (resp. "email").
 */

import { googleClientId } from "./config.js";
import { showToast } from "./ui.js";

const storageKey = "svetSmartfonovSignedUser";

let signedUser = loadSignedUser();

function loadSignedUser() {
    try {
        return JSON.parse(localStorage.getItem(storageKey)) || null;
    } catch (e) {
        return null;
    }
}

/**
 * Vráti prihláseného používateľa {name, email, picture} alebo null.
 */
export function getSignedUser() {
    return signedUser;
}

/**
 * Doplní meno a e-mail prihláseného používateľa do polí formulárov v rámci elementu root.
 */
export function fillAuthorFields(root = document) {
    if (!signedUser || !root) {
        return;
    }
    // nastaví sa aj defaultValue, aby meno zostalo vyplnené aj po stlačení Reset vo formulári
    root.querySelectorAll('[data-signed-user="name"]').forEach(input => {
        input.value = signedUser.name;
        input.defaultValue = signedUser.name;
    });
    if (signedUser.email) {
        root.querySelectorAll('[data-signed-user="email"]').forEach(input => {
            input.value = signedUser.email;
            input.defaultValue = signedUser.email;
        });
    }
}

/**
 * Po odhlásení vyprázdni polia, ktoré obsahujú údaje odhláseného používateľa
 * (polia s iným, ručne zadaným menom ostanú nezmenené).
 */
function clearAuthorFields(user) {
    document.querySelectorAll('[data-signed-user="name"]').forEach(input => {
        if (input.value === user.name) input.value = "";
        if (input.defaultValue === user.name) input.defaultValue = "";
    });
    document.querySelectorAll('[data-signed-user="email"]').forEach(input => {
        if (input.value === user.email) input.value = "";
        if (input.defaultValue === user.email) input.defaultValue = "";
    });
}

/**
 * Dekóduje payload JWT tokenu od Google (base64url + UTF-8, aby fungovala aj diakritika v mene).
 */
function decodeJwtPayload(token) {
    let base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4) {
        base64 += "=";
    }
    const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
}

function handleCredentialResponse(response) {
    const payload = decodeJwtPayload(response.credential);
    signedUser = {
        name: payload.name || `${payload.given_name || ""} ${payload.family_name || ""}`.trim(),
        email: payload.email || "",
        picture: payload.picture || ""
    };
    localStorage.setItem(storageKey, JSON.stringify(signedUser));
    renderUserBox();
    fillAuthorFields();
    showToast(`Vitajte, ${signedUser.name}!`);
}

function signOut() {
    const oldUser = signedUser;
    signedUser = null;
    localStorage.removeItem(storageKey);
    if (window.google && google.accounts && google.accounts.id) {
        google.accounts.id.disableAutoSelect();
    }
    if (oldUser) {
        clearAuthorFields(oldUser);
    }
    renderUserBox();
    showToast("Boli ste odhlásený.", "info");
}

/**
 * Prepne v hlavičke zobrazenie: tlačidlo "Prihlásiť sa" alebo meno prihláseného a "Odhlásiť sa".
 */
function renderUserBox() {
    const signInElm = document.getElementById("googleSignInButton");
    const signedInElm = document.getElementById("googleSignedIn");

    if (signedUser) {
        signInElm.classList.add("hiddenElm");
        signedInElm.classList.remove("hiddenElm");
        document.getElementById("googleUserName").textContent = signedUser.name;
        const pictureElm = document.getElementById("googleUserPicture");
        if (signedUser.picture) {
            pictureElm.src = signedUser.picture;
            pictureElm.classList.remove("hiddenElm");
        } else {
            pictureElm.classList.add("hiddenElm");
        }
    } else {
        signInElm.classList.remove("hiddenElm");
        signedInElm.classList.add("hiddenElm");
    }
}

/**
 * Inicializácia: vykreslí stav prihlásenia a po načítaní knižnice Google aj prihlasovacie tlačidlo.
 */
export function initGoogleSignIn() {
    document.getElementById("btSignOut").addEventListener("click", signOut);
    renderUserBox();

    const startGoogle = () => {
        google.accounts.id.initialize({
            client_id: googleClientId,
            callback: handleCredentialResponse,
            context: "signin",
            ux_mode: "popup",
            auto_select: false
        });
        google.accounts.id.renderButton(document.getElementById("googleSignInButton"), {
            type: "standard",
            theme: "filled_blue",
            size: "medium",
            text: "signin_with",
            shape: "pill",
            logo_alignment: "left"
        });
    };

    // knižnica sa načítava asynchrónne, môže byť pripravená skôr alebo neskôr ako tento modul
    if (window.google && google.accounts && google.accounts.id) {
        startGoogle();
    } else {
        window.onGoogleLibraryLoad = startGoogle;
    }
}
