/*
 * Drobné prvky používateľského rozhrania: notifikácie (toast) a zväčšenie fotiek z galérie (lightbox).
 */

/**
 * Zobrazí krátku notifikáciu v pravom dolnom rohu (namiesto window.alert).
 * @param message - text notifikácie
 * @param type - "success", "error" alebo "info"
 */
export function showToast(message, type = "success") {
    const container = document.getElementById("toastContainer");
    if (!container) {
        window.alert(message);
        return;
    }

    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    const text = document.createElement("span");
    text.textContent = message;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", "Zavrieť hlásenie");
    closeBtn.textContent = "×";
    toast.append(text, closeBtn);
    container.appendChild(toast);

    const remove = () => {
        toast.classList.add("toast-hide");
        setTimeout(() => toast.remove(), 300);
    };
    closeBtn.addEventListener("click", remove);
    // chybové hlásenie zostane, kým ho používateľ nezavrie; ostatné zmiznú samé
    if (type !== "error") {
        setTimeout(remove, 4000);
    }
}

/**
 * Po kliknutí na fotku v galérii (tlačidlo s atribútom data-full) ju zobrazí zväčšenú v elemente dialog.
 */
export function initLightbox() {
    const dialog = document.getElementById("lightbox");
    if (!dialog || typeof dialog.showModal !== "function") {
        return;
    }
    const img = document.getElementById("lightboxImg");
    const caption = document.getElementById("lightboxCaption");

    document.addEventListener("click", event => {
        const trigger = event.target.closest(".gallery-item[data-full], .hero-media[data-full], .sidebar-photo[data-full]");
        if (!trigger) {
            return;
        }
        img.src = trigger.dataset.full;
        img.alt = trigger.dataset.caption || "";
        caption.textContent = trigger.dataset.caption || "";
        dialog.showModal();
    });

    // zatvorenie tlačidlom alebo kliknutím mimo fotky (Esc funguje v dialógu automaticky)
    dialog.addEventListener("click", event => {
        if (event.target === dialog || event.target.closest(".lightbox-close")) {
            dialog.close();
        }
    });
}
