/*
 * Trieda na obsluhu formulára pre pridávanie (POST) a editáciu (PUT) článkov
 * a pre nahranie obrázka na server. Všetky požiadavky idú cez AJAX XMLHttpRequest.
 * Formulár pochádza zo šablóny id="template-article-form" v index.html.
 */

import { sendAjax } from "./ajax.js";
import { fillAuthorFields } from "./googleSignIn.js";
import { showToast } from "./ui.js";

export default class ArticleFormsHandler {

    /**
     * @param articlesServerUrl - základ URL servera, napr. https://wt.kpi.fei.tuke.sk/api
     * @param blogTag - kľúčové slovo, ktoré sa automaticky pridá každému článku tohto blogu
     */
    constructor(articlesServerUrl, blogTag) {
        this.serverUrl = articlesServerUrl;
        this.blogTag = blogTag;
    }

    /**
     * Priradí obsluhe formulár a údaje o článku.
     * @param formElementId - id formulára, napr. "articleForm"
     * @param cssClass2hideElement - CSS trieda, ktorá element skryje, napr. "hiddenElm"
     * @param articleId - id editovaného článku; hodnota < 0 znamená pridanie nového článku
     * @param offset - offset stránky zoznamu článkov, na ktorú sa má používateľ vrátiť
     * @param totalCount - celkový počet článkov
     */
    assignFormAndArticle(formElementId, cssClass2hideElement, articleId, offset, totalCount) {
        this.cssCl2hideElm = cssClass2hideElement;
        const artForm = document.getElementById(formElementId);
        this.formElements = artForm.elements;
        this.articleId = Number(articleId);
        this.offset = offset;
        this.totalCount = totalCount;

        this.formElements.namedItem("btShowFileUpload").onclick = () => this.showFileUpload();
        this.formElements.namedItem("btFileUpload").onclick = () => this.uploadImg();
        this.formElements.namedItem("btCancelFileUpload").onclick = () => this.cancelFileUpload();

        if (this.articleId >= 0) {
            artForm.onsubmit = event => this.processArtEditFrmData(event);
        } else {
            artForm.onsubmit = event => this.processArtInsertFrmData(event);
        }

        // prihlásený používateľ sa automaticky doplní ako autor
        fillAuthorFields(artForm);
    }

    showFileUpload() {
        this.formElements.namedItem("fsetFileUpload").classList.remove(this.cssCl2hideElm);
        this.formElements.namedItem("btShowFileUpload").classList.add(this.cssCl2hideElm);
    }

    cancelFileUpload() {
        this.formElements.namedItem("fsetFileUpload").classList.add(this.cssCl2hideElm);
        this.formElements.namedItem("btShowFileUpload").classList.remove(this.cssCl2hideElm);
    }

    /**
     * Nahrá vybraný obrázok na server (POST /fileUpload) a jeho URL vloží do poľa imageLink.
     */
    uploadImg() {
        const files = this.formElements.namedItem("flElm").files;

        if (files.length === 0) {
            showToast("Vyberte, prosím, súbor s obrázkom.", "error");
            return;
        }

        const imgData = new FormData(); // obrázok sú binárne údaje, preto FormData
        imgData.append("file", files[0]);

        const uploadBtn = this.formElements.namedItem("btFileUpload");
        uploadBtn.disabled = true;

        sendAjax("POST", `${this.serverUrl}/fileUpload`, imgData,
            responseJSON => {
                uploadBtn.disabled = false;
                this.formElements.namedItem("imageLink").value = responseJSON.fullFileUrl;
                this.cancelFileUpload();
                showToast("Obrázok bol nahraný na server.");
            },
            errMessage => {
                uploadBtn.disabled = false;
                showToast(`Obrázok sa nepodarilo nahrať. ${errMessage}`, "error");
            }
        );
    }

    /**
     * Zozbiera a skontroluje údaje z formulára. Vráti objekt článku alebo null pri chybe.
     */
    getArticleDataFromForm() {
        const articleData = {
            title: this.formElements.namedItem("title").value.trim(),
            content: this.formElements.namedItem("content").value.trim(),
            author: this.formElements.namedItem("author").value.trim(),
            imageLink: this.formElements.namedItem("imageLink").value.trim(),
            tags: this.formElements.namedItem("tags").value
        };

        if (!(articleData.title && articleData.content)) {
            showToast("Zadajte, prosím, názov a obsah článku.", "error");
            return null;
        }

        if (!articleData.author) {
            articleData.author = "Anonym";
        }

        if (!articleData.imageLink) {
            delete articleData.imageLink;
        }

        // reťazec kľúčových slov -> pole bez prázdnych a duplicitných položiek;
        // na koniec sa vždy pridá skryté kľúčové slovo blogu
        const tags = articleData.tags.split(",")
            .map(tag => tag.trim())
            .filter(tag => tag && tag !== this.blogTag);
        articleData.tags = [...new Set(tags), this.blogTag];

        return articleData;
    }

    setSubmitDisabled(disabled) {
        const submitBtn = document.querySelector("#articleForm button[type='submit']");
        if (submitBtn) {
            submitBtn.disabled = disabled;
        }
    }

    /**
     * Uloží upravený článok na server (PUT /article/{id}) a zobrazí ho.
     */
    processArtEditFrmData(event) {
        event.preventDefault();
        const articleData = this.getArticleDataFromForm();
        if (!articleData) {
            return;
        }

        this.setSubmitDisabled(true);
        sendAjax("PUT", `${this.serverUrl}/article/${this.articleId}`, articleData,
            () => {
                showToast("Zmeny v článku boli uložené.");
                window.location.hash = `#article/${this.articleId}/${this.offset}/${this.totalCount}`;
            },
            errMessage => {
                this.setSubmitDisabled(false);
                showToast(`Upravený článok sa nepodarilo uložiť. ${errMessage}`, "error");
            }
        );
    }

    /**
     * Uloží nový článok na server (POST /article) a zobrazí ho.
     */
    processArtInsertFrmData(event) {
        event.preventDefault();
        const articleData = this.getArticleDataFromForm();
        if (!articleData) {
            return;
        }

        this.setSubmitDisabled(true);
        sendAjax("POST", `${this.serverUrl}/article`, articleData,
            responseJSON => {
                showToast("Nový článok bol pridaný.");
                const newTotal = Number(this.totalCount) + 1;
                if (responseJSON && responseJSON.id !== undefined) {
                    window.location.replace(`#article/${responseJSON.id}/${this.offset}/${newTotal}`);
                } else {
                    window.location.replace(`#articles/${this.offset}/${newTotal}`);
                }
            },
            errMessage => {
                this.setSubmitDisabled(false);
                showToast(`Nový článok sa nepodarilo uložiť. ${errMessage}`, "error");
            }
        );
    }
}
