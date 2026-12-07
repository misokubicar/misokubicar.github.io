// počítadlo navigácií: AJAX odpoveď, ktorá príde po prechode na inú trasu, sa podľa neho zahodí
export let navigationId = 0;

export default class ParamHashRouter {
    constructor(routes, inithash) {
        this.routes = routes;

        window.addEventListener("hashchange", event => this.doRouting(event));

        const initialRoute = window.location.hash.slice(1).split("/")[0];
        if (this.routes.some(route => route.hash === initialRoute)) {
            this.doRouting();
        } else { // prázdny alebo neznámy fragment (napr. #menuTitle po obnovení stránky)
            window.location.replace("#" + inithash);
        }
    }

    doRouting() {
        let hash = window.location.hash;
        if (hash) {
            hash = hash[0] === "#" ? hash.slice(1) : hash;
            const hashParts = hash.split("/");
            const matchingRoute = this.routes.find(route => route.hash === hashParts[0]);

            if (matchingRoute) {
                navigationId++;
                this.updateActiveNav(matchingRoute.navHash || hashParts[0]);
                hashParts.shift();
                matchingRoute.getTemplate(matchingRoute.target, ...hashParts);
                window.scrollTo(0, 0);
            }
        }
    }

    updateActiveNav(activeHash) {
        const navLinks = document.querySelectorAll(".site-nav .nav-link");
        navLinks.forEach(link => {
            if (link.dataset.route === activeHash) {
                link.classList.add("active");
            } else {
                link.classList.remove("active");
            }
        });
    }
}
