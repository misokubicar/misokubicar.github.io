/*
 * Pomocné funkcie: AJAX požiadavka cez XMLHttpRequest a formátovanie údajov.
 */

/**
 * Pošle AJAX požiadavku (XMLHttpRequest) na server.
 * @param method - HTTP metóda: GET, POST, PUT alebo DELETE
 * @param url - úplná URL adresa služby
 * @param data - telo požiadavky: objekt (odošle sa ako JSON), FormData (napr. obrázok) alebo undefined
 * @param onSuccess - volá sa pri odpovedi 2xx s parametrami (responseJSON, xhr); responseJSON je null, ak je telo prázdne
 * @param onError - volá sa pri chybe s parametrami (chybová správa, xhr)
 */
export function sendAjax(method, url, data, onSuccess, onError) {
    const ajax = new XMLHttpRequest();

    ajax.addEventListener("load", function () {
        if (this.status >= 200 && this.status < 300) {
            let responseJSON = null;
            if (this.responseText) {
                try {
                    responseJSON = JSON.parse(this.responseText);
                } catch (e) {
                    responseJSON = null;
                }
            }
            onSuccess(responseJSON, this);
        } else {
            if (this.status === 403) {
                onError("Prístup na server bol zamietnutý (403). Server kurzu je dostupný len zo siete TUKE alebo cez VPN TUKE.", this);
                return;
            }
            // z odpovede servera (môže to byť aj HTML stránka) sa zoberie len krátky čistý text
            const detail = (this.responseText || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
            onError(`Server odpovedal chybou ${this.status} ${this.statusText}. ${detail}`.trim(), this);
        }
    });

    ajax.addEventListener("error", function () {
        onError("Nepodarilo sa spojiť so serverom kurzu. Server je dostupný len zo siete TUKE alebo cez VPN TUKE, prípadne skontrolujte pripojenie na internet.", this);
    });

    ajax.open(method, url, true);

    if (data instanceof FormData) {
        ajax.send(data); // Content-Type nastaví prehliadač sám (multipart/form-data)
    } else if (data !== undefined) {
        ajax.setRequestHeader("Content-Type", "application/json;charset=utf-8");
        ajax.send(JSON.stringify(data));
    } else {
        ajax.send();
    }
}

/**
 * Prevedie parameter z URL fragmentu na nezáporné celé číslo (chýbajúci alebo neplatný parameter = 0).
 */
export function toOffset(valueFromHash) {
    const num = Number(valueFromHash);
    return Number.isInteger(num) && num > 0 ? num : 0;
}

/**
 * Naformátuje dátum zo servera (ISO reťazec) do slovenského formátu.
 */
export function formatDate(isoString) {
    if (!isoString) {
        return "";
    }
    const date = new Date(isoString);
    if (isNaN(date)) {
        return "";
    }
    return date.toLocaleString("sk-SK", {
        day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit"
    });
}
