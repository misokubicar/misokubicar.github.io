import { showToast } from "./ui.js";

export default function processOpnFrmData(event) {
    event.preventDefault();

    const frmElm = event.target;
    const nopName = document.getElementById("nameElm").value.trim();
    const nopEmail = document.getElementById("emailElm").value.trim();
    const nopImgUrl = document.getElementById("imgUrlElm").value.trim();
    const nopKeywords = document.getElementById("keywordsElm").value.trim();
    const nopPreference = frmElm.elements["phonePreference"].value;
    const nopWillReturn = document.getElementById("willReturnElm").checked;
    const nopOpn = document.getElementById("opnElm").value.trim();

    if (nopName === "" || nopEmail === "" || nopOpn === "") {
        showToast("Prosím, vyplňte všetky povinné polia (meno, e-mail a názor).", "error");
        return;
    }

    const newOpinion = {
        name: nopName,
        email: nopEmail,
        imageUrl: nopImgUrl,
        keywords: nopKeywords,
        phonePreference: nopPreference,
        willReturn: nopWillReturn,
        comment: nopOpn,
        created: new Date()
    };

    let opinions = [];
    if (localStorage.myTreesComments) {
        opinions = JSON.parse(localStorage.myTreesComments);
    }

    opinions.push(newOpinion);
    localStorage.myTreesComments = JSON.stringify(opinions);

    frmElm.reset();
    showToast("Ďakujeme, váš názor bol uložený.");
    window.location.hash = "#opinions";
}