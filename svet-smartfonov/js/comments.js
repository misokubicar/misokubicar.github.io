/*
 * Zobrazenie stránkovaných komentárov pod článkom (po commentsPerPage) a pridávanie nových komentárov.
 * Stránka komentárov je 5. parametrom trasy: #article/{idČlánku}/{offset}/{totalCount}/{offsetKomentárov}
 */

import Mustache from "./mustache.js";
import { urlBase, commentsPerPage } from "./config.js";
import { sendAjax, toOffset, formatDate } from "./ajax.js";
import { fillAuthorFields } from "./googleSignIn.js";
import { showToast } from "./ui.js";

// celkový počet komentárov aktuálne zobrazeného článku (z poslednej odpovede servera)
let lastCommentsTotal = 0;

// poradové číslo poslednej požiadavky na komentáre (staršie odpovede sa ignorujú)
let commentsRequestId = 0;

function articleHash(artId, offset, totalCount, commentOffset) {
    return `#article/${artId}/${offset}/${totalCount}/${commentOffset}`;
}

/**
 * Stiahne zo servera jednu stránku komentárov k článku a vykreslí ju do elementu targetElm.
 */
export function fetchAndDisplayComments(targetElm, artId, offset, totalCount, commentOffsetFromHash, scrollToComments) {
    const commentOffset = toOffset(commentOffsetFromHash);
    const targetNode = document.getElementById(targetElm);
    if (!targetNode) {
        return;
    }
    targetNode.innerHTML = '<div class="skeleton skeleton-title"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line short"></div><span class="sr-only">Načítavam komentáre...</span>';

    const url = `${urlBase}/article/${artId}/comment?offset=${commentOffset}&max=${commentsPerPage}`;
    const requestId = ++commentsRequestId; // neskorá odpoveď nesmie prepísať novšiu

    sendAjax("GET", url, undefined,
        responseJSON => {
            if (requestId !== commentsRequestId || !document.body.contains(targetNode)) {
                return;
            }
            const comments = (responseJSON && responseJSON.comments) || [];
            const meta = (responseJSON && responseJSON.meta) || {};
            const total = typeof meta.totalCount === "number" ? meta.totalCount : comments.length;
            lastCommentsTotal = total;

            // stránka mimo rozsahu (napr. ručne zadaný fragment) -> posledná existujúca stránka
            if (comments.length === 0 && commentOffset > 0 && total > 0) {
                const lastOffset = Math.floor((total - 1) / commentsPerPage) * commentsPerPage;
                window.location.replace(articleHash(artId, offset, totalCount, lastOffset));
                return;
            }

            const view = {
                totalCount: total,
                comments: comments.map(comment => ({
                    author: comment.author || "Anonym",
                    text: comment.text,
                    dateText: formatDate(comment.dateCreated)
                })),
                currentPage: Math.floor(commentOffset / commentsPerPage) + 1,
                totalPages: Math.max(1, Math.ceil(total / commentsPerPage)),
                hasPagination: total > commentsPerPage
            };

            if (commentOffset > 0) {
                view.prevLink = articleHash(artId, offset, totalCount, Math.max(0, commentOffset - commentsPerPage));
            }
            if (commentOffset + commentsPerPage < total) {
                view.nextLink = articleHash(artId, offset, totalCount, commentOffset + commentsPerPage);
            }

            targetNode.innerHTML = Mustache.render(document.getElementById("template-comments").innerHTML, view);

            if (scrollToComments) {
                targetNode.scrollIntoView({ block: "start" });
            }
        },
        errMessage => {
            if (requestId !== commentsRequestId || !document.body.contains(targetNode)) {
                return;
            }
            targetNode.innerHTML = `<p class="error-box"></p>`;
            targetNode.firstChild.textContent = `Komentáre sa nepodarilo načítať. ${errMessage}`;
        }
    );
}

/**
 * Obsluha tlačidla Add Comment a formulára na pridanie komentára (bez smerovača).
 * Článok aj komentáre zostávajú pri pridávaní viditeľné.
 */
export function setupCommentForm(artId, offset, totalCount) {
    const showBtn = document.getElementById("btShowCommentForm");
    const form = document.getElementById("commentForm");
    const cancelBtn = document.getElementById("btCancelComment");

    const hideForm = () => {
        form.reset();
        form.classList.add("hiddenElm");
        showBtn.classList.remove("hiddenElm");
    };

    showBtn.addEventListener("click", () => {
        form.classList.remove("hiddenElm");
        showBtn.classList.add("hiddenElm");
        fillAuthorFields(form);
        form.elements.namedItem("commentText").focus();
    });

    cancelBtn.addEventListener("click", hideForm);

    form.addEventListener("submit", event => {
        event.preventDefault();

        const commentData = {
            author: form.elements.namedItem("commentAuthor").value.trim() || "Anonym",
            text: form.elements.namedItem("commentText").value.trim()
        };

        if (!commentData.text) {
            showToast("Napíšte, prosím, text komentára.", "error");
            return;
        }

        const submitBtn = form.querySelector("button[type='submit']");
        submitBtn.disabled = true;

        sendAjax("POST", `${urlBase}/article/${artId}/comment`, commentData,
            () => {
                submitBtn.disabled = false;
                hideForm();
                showToast("Komentár bol pridaný.");

                // nový komentár je na poslednej stránke komentárov
                const newTotal = lastCommentsTotal + 1;
                const lastOffset = Math.floor((newTotal - 1) / commentsPerPage) * commentsPerPage;
                const newHash = articleHash(artId, offset, totalCount, lastOffset);

                if (window.location.hash === newHash) {
                    fetchAndDisplayComments("comments", artId, offset, totalCount, lastOffset, true);
                } else {
                    window.location.hash = newHash;
                }
            },
            errMessage => {
                submitBtn.disabled = false;
                showToast(`Komentár sa nepodarilo uložiť. ${errMessage}`, "error");
            }
        );
    });
}
