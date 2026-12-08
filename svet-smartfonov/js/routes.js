import Mustache from "./mustache.js";
import processOpnFrmData from "./addOpinion.js";
import ArticleFormsHandler from "./articleFormsHandler.js";
import { urlBase, articlesPerPage, blogTag } from "./config.js";
import { sendAjax, toOffset, formatDate } from "./ajax.js";
import { fetchAndDisplayComments, setupCommentForm } from "./comments.js";
import { fillAuthorFields } from "./googleSignIn.js";
import { navigationId } from "./paramHashRouter.js";
import { showToast } from "./ui.js";

const artFrmHandler = new ArticleFormsHandler(urlBase, blogTag);

/*
 * Trasy (parametre sú oddelené "/"):
 *  #articles/{offset}/{totalCount}                              - stránkovaný zoznam MOJICH článkov (s tagom blogu)
 *  #allArticles/{offset}/{totalCount}                           - všetky články na serveri (cudzie len na čítanie)
 *  #article/{id}/{offset}/{totalCount}/{offsetKomentárov}       - článok + stránkované komentáre
 *  #artEdit/{id}/{offset}/{totalCount}                          - editácia článku
 *  #artDelete/{id}/{offset}/{totalCount}                        - vymazanie článku
 *  #artInsert/{offset}/{totalCount}                             - pridanie nového článku
 * navHash určuje, ktorá položka menu sa zvýrazní.
 */
export default [
    {
        hash: "welcome",
        target: "router-view",
        getTemplate: (targetElm) => {
            document.getElementById(targetElm).innerHTML =
                document.getElementById("template-welcome").innerHTML;
        }
    },
    {
        hash: "articles",
        target: "router-view",
        getTemplate: (targetElm, offset, totalCount) =>
            fetchAndDisplayArticles(targetElm, offset, totalCount, "articles")
    },
    {
        hash: "allArticles",
        navHash: "articles",
        target: "router-view",
        getTemplate: (targetElm, offset, totalCount) =>
            fetchAndDisplayArticles(targetElm, offset, totalCount, "allArticles")
    },
    {
        hash: "article",
        navHash: "articles",
        target: "router-view",
        getTemplate: fetchAndDisplayArticleDetail
    },
    {
        hash: "artEdit",
        navHash: "articles",
        target: "router-view",
        getTemplate: editArticle
    },
    {
        hash: "artDelete",
        navHash: "articles",
        target: "router-view",
        getTemplate: deleteArticle
    },
    {
        hash: "artInsert",
        target: "router-view",
        getTemplate: insertArticle
    },
    {
        hash: "opinions",
        target: "router-view",
        getTemplate: createHtml4opinions
    },
    {
        hash: "addOpinion",
        target: "router-view",
        getTemplate: (targetElm) => {
            document.getElementById(targetElm).innerHTML =
                document.getElementById("template-addOpinion").innerHTML;
            const opnFrm = document.getElementById("opnFrm");
            opnFrm.addEventListener("submit", processOpnFrmData);
            fillAuthorFields(opnFrm);
        }
    }
];

function renderError(targetElm, errMessage) {
    document.getElementById(targetElm).innerHTML = Mustache.render(
        document.getElementById("template-articles-error").innerHTML,
        { errMessage: errMessage }
    );
}

// animovaná "kostra" obsahu počas načítavania (skeleton loading)
function showLoading(targetElm, text) {
    document.getElementById(targetElm).innerHTML =
        `<article class="post-card" aria-busy="true">
            <div class="skeleton skeleton-title"></div>
            <div class="skeleton skeleton-line"></div>
            <div class="skeleton skeleton-line"></div>
            <div class="skeleton skeleton-line short"></div>
            <span class="sr-only">${text}</span>
        </article>`;
}

/* ---------- Názory návštevníkov (localStorage) ---------- */

function createHtml4opinions(targetElm) {
    const opinionsFromStorage = localStorage.myTreesComments;
    let opinionsView = [];

    if (opinionsFromStorage) {
        const storedOpinions = JSON.parse(opinionsFromStorage);
        opinionsView = storedOpinions.map(opinion => ({
            name: opinion.name,
            email: opinion.email || "-",
            imageUrl: opinion.imageUrl || "",
            keywords: opinion.keywords || "",
            phonePreference: opinion.phonePreference || "-",
            comment: opinion.comment,
            createdDate: (new Date(opinion.created)).toDateString(),
            willReturnMessage: opinion.willReturn
                ? "Na túto stránku sa v budúcnosti určite vrátim."
                : "Stačila mi jedna návšteva."
        }));
    }

    document.getElementById(targetElm).innerHTML = Mustache.render(
        document.getElementById("template-opinions").innerHTML,
        opinionsView
    );
}

/* ---------- Zoznam článkov ---------- */

// z ktorého zoznamu (moje / všetky) používateľ prišiel na detail -> kam vedie "Back"
let lastListRoute = "articles";

/**
 * Do každého článku v zozname doplní odkaz na jeho detail (trasa article).
 */
function addArtDetailLink2ResponseJson(responseJSON, offset, totalCount) {
    responseJSON.articles = responseJSON.articles.map(article => ({
        ...article,
        detailLink: `#article/${article.id}/${offset}/${totalCount}`
    }));
}

/**
 * Úloha 4: zoznam článkov zo servera neobsahuje telá (content).
 * Pre každý článok sa preto pošle samostatná požiadavka GET /article/{id}
 * a po prijatí všetkých odpovedí sa zavolá onAllDone.
 */
function fetchArticleContents(articles, onAllDone) {
    let remaining = articles.length;
    if (remaining === 0) {
        onAllDone();
        return;
    }

    articles.forEach(article => {
        sendAjax("GET", `${urlBase}/article/${article.id}`, undefined,
            responseJSON => {
                article.content = responseJSON ? responseJSON.content : "";
                remaining--;
                if (remaining === 0) onAllDone();
            },
            () => {
                article.contentError = "Obsah článku sa nepodarilo načítať.";
                remaining--;
                if (remaining === 0) onAllDone();
            }
        );
    });
}

function fetchAndDisplayArticles(targetElm, offsetFromHash, totalCountFromHash, listRoute = "articles") {
    const offset = toOffset(offsetFromHash);
    const myNavigation = navigationId; // neskorá odpoveď nesmie prepísať inú stránku
    const onlyMine = listRoute === "articles";
    lastListRoute = listRoute;
    showLoading(targetElm, "Načítavam články zo servera...");

    // tag = vlastné kľúčové slovo -> zobrazia sa len články tohto blogu;
    // v zozname "Všetky na serveri" sa filter nepoužije
    const tagFilter = onlyMine ? `tag=${encodeURIComponent(blogTag)}&` : "";
    const url = `${urlBase}/article?${tagFilter}offset=${offset}&max=${articlesPerPage}`;

    sendAjax("GET", url, undefined,
        responseJSON => {
            if (navigationId !== myNavigation) {
                return;
            }
            const meta = responseJSON.meta || {};
            const totalCount = typeof meta.totalCount === "number"
                ? meta.totalCount
                : Number(totalCountFromHash) || responseJSON.articles.length;
            const currentOffset = typeof meta.offset === "number" ? meta.offset : offset;

            // stránka mimo rozsahu (napr. po vymazaní posledného článku na stránke) -> posledná stránka
            if (responseJSON.articles.length === 0 && currentOffset > 0 && totalCount > 0) {
                const lastOffset = Math.floor((totalCount - 1) / articlesPerPage) * articlesPerPage;
                window.location.replace(`#${listRoute}/${lastOffset}/${totalCount}`);
                return;
            }

            if (currentOffset > 0) {
                responseJSON.prevLink = `#${listRoute}/${Math.max(0, currentOffset - articlesPerPage)}/${totalCount}`;
            }
            if (currentOffset + articlesPerPage < totalCount) {
                responseJSON.nextLink = `#${listRoute}/${currentOffset + articlesPerPage}/${totalCount}`;
            }

            responseJSON.totalCount = totalCount;
            responseJSON.currentPage = Math.floor(currentOffset / articlesPerPage) + 1;
            responseJSON.totalPages = Math.max(1, Math.ceil(totalCount / articlesPerPage));
            responseJSON.insertLink = onlyMine ? `#artInsert/${currentOffset}/${totalCount}` : "#artInsert";
            responseJSON.onlyMine = onlyMine;
            responseJSON.listTitle = onlyMine ? "Moje články" : "Všetky články na serveri";
            responseJSON.mineTabClass = onlyMine ? "list-tab active" : "list-tab";
            responseJSON.allTabClass = onlyMine ? "list-tab" : "list-tab active";
            responseJSON.mineCurrent = onlyMine ? "page" : "false";
            responseJSON.allCurrent = onlyMine ? "false" : "page";

            addArtDetailLink2ResponseJson(responseJSON, currentOffset, totalCount);

            fetchArticleContents(responseJSON.articles, () => {
                // používateľ mohol medzitým prejsť inam -> nevykresľovať starý zoznam
                if (navigationId !== myNavigation) {
                    return;
                }
                document.getElementById(targetElm).innerHTML = Mustache.render(
                    document.getElementById("template-articles").innerHTML,
                    responseJSON
                );
            });
        },
        errMessage => {
            if (navigationId === myNavigation) {
                renderError(targetElm, errMessage);
            }
        }
    );
}

/* ---------- Detail, editácia, vymazanie a pridanie článku ---------- */

function fetchAndDisplayArticleDetail(targetElm, artIdFromHash, offsetFromHash, totalCountFromHash, commentOffsetFromHash) {
    // pri stránkovaní komentárov toho istého článku sa znova načítajú len komentáre
    const shownArticle = document.getElementById("articleDetail");
    if (shownArticle && shownArticle.dataset.articleId === String(artIdFromHash)) {
        fetchAndDisplayComments("comments", artIdFromHash, toOffset(offsetFromHash),
            toOffset(totalCountFromHash), commentOffsetFromHash, commentOffsetFromHash !== undefined);
        return;
    }
    fetchAndProcessArticle(targetElm, artIdFromHash, offsetFromHash, totalCountFromHash, false, commentOffsetFromHash);
}

function editArticle(targetElm, artIdFromHash, offsetFromHash, totalCountFromHash) {
    fetchAndProcessArticle(targetElm, artIdFromHash, offsetFromHash, totalCountFromHash, true);
}

/**
 * Stiahne článok zo servera a vykreslí ho buď na zobrazenie (šablóna template-article
 * + komentáre), alebo do formulára na editáciu (šablóna template-article-form).
 */
function fetchAndProcessArticle(targetElm, artIdFromHash, offsetFromHash, totalCountFromHash, forEdit, commentOffsetFromHash) {
    const offset = toOffset(offsetFromHash);
    const totalCount = toOffset(totalCountFromHash);
    const url = `${urlBase}/article/${artIdFromHash}`;
    const myNavigation = navigationId; // neskorá odpoveď nesmie prepísať inú stránku

    showLoading(targetElm, "Načítavam článok...");

    sendAjax("GET", url, undefined,
        responseJSON => {
            if (navigationId !== myNavigation) {
                return;
            }
            // skryté kľúčové slovo blogu sa nezobrazuje ani needituje
            const visibleTags = (responseJSON.tags || []).filter(tag => tag !== blogTag);
            // článok iného autora (bez tagu blogu) je len na čítanie
            const isMine = (responseJSON.tags || []).includes(blogTag);
            const backListRoute = isMine ? lastListRoute : "allArticles";

            if (forEdit && !isMine) {
                showToast("Tento článok nepatrí do tvojho blogu, preto ho nemôžeš upravovať.", "error");
                window.location.replace(`#article/${artIdFromHash}/${offset}/${totalCount}`);
                return;
            }

            if (forEdit) {
                const view = {
                    ...responseJSON,
                    tags: visibleTags.join(", "),
                    formTitle: "Úprava článku",
                    submitBtTitle: "Uložiť článok",
                    backLink: `#article/${artIdFromHash}/${offset}/${totalCount}`
                };
                document.getElementById(targetElm).innerHTML = Mustache.render(
                    document.getElementById("template-article-form").innerHTML,
                    view
                );
                artFrmHandler.assignFormAndArticle("articleForm", "hiddenElm", artIdFromHash, offset, totalCount);
            } else {
                const view = {
                    ...responseJSON,
                    tagsText: visibleTags.join(", "),
                    dateText: formatDate(responseJSON.dateCreated),
                    backLink: `#${backListRoute}/${offset}/${totalCount}`,
                    isMine: isMine,
                    editLink: `#artEdit/${responseJSON.id}/${offset}/${totalCount}`,
                    deleteLink: `#artDelete/${responseJSON.id}/${offset}/${totalCount}`
                };
                document.getElementById(targetElm).innerHTML = Mustache.render(
                    document.getElementById("template-article").innerHTML,
                    view
                );
                fetchAndDisplayComments("comments", artIdFromHash, offset, totalCount,
                    commentOffsetFromHash, toOffset(commentOffsetFromHash) > 0);
                setupCommentForm(artIdFromHash, offset, totalCount);
            }
        },
        (errMessage, xhr) => {
            if (navigationId !== myNavigation) {
                return;
            }
            renderError(targetElm, xhr.status === 404
                ? "Článok sa na serveri nenašiel (mohol byť vymazaný)."
                : errMessage);
        }
    );
}

/**
 * Vymazanie článku (DELETE /article/{id}) po potvrdení používateľom.
 */
function deleteArticle(targetElm, artIdFromHash, offsetFromHash, totalCountFromHash) {
    const offset = toOffset(offsetFromHash);
    const totalCount = toOffset(totalCountFromHash);
    const articleLink = `#article/${artIdFromHash}/${offset}/${totalCount}`;

    if (!window.confirm("Naozaj chcete vymazať tento článok? Túto akciu nie je možné vrátiť späť.")) {
        const shownArticle = document.getElementById("articleDetail");
        if (shownArticle && shownArticle.dataset.articleId === String(artIdFromHash)) {
            window.history.back(); // návrat na článok, trasa artDelete nezostane v histórii
        } else {
            window.location.replace(articleLink);
        }
        return;
    }

    showLoading(targetElm, "Mažem článok...");

    sendAjax("DELETE", `${urlBase}/article/${artIdFromHash}`, undefined,
        () => {
            const newTotal = Math.max(0, totalCount - 1);
            const newOffset = offset >= newTotal && offset > 0 ? Math.max(0, offset - articlesPerPage) : offset;
            showToast("Článok bol vymazaný.");
            window.location.replace(`#articles/${newOffset}/${newTotal}`);
        },
        errMessage => {
            showToast(`Článok sa nepodarilo vymazať. ${errMessage}`, "error");
            window.location.replace(articleLink);
        }
    );
}

/**
 * Formulár na pridanie nového článku (trasa artInsert, položka menu "Pridať článok").
 */
function insertArticle(targetElm, offsetFromHash, totalCountFromHash) {
    const offset = toOffset(offsetFromHash);
    const totalCount = toOffset(totalCountFromHash);

    document.getElementById(targetElm).innerHTML = Mustache.render(
        document.getElementById("template-article-form").innerHTML,
        {
            formTitle: "Nový článok",
            submitBtTitle: "Pridať článok",
            backLink: `#articles/${offset}/${totalCount}`
        }
    );
    artFrmHandler.assignFormAndArticle("articleForm", "hiddenElm", -1, offset, totalCount);
}
