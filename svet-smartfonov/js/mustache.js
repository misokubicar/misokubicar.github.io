const entityMap = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
    "/": "&#x2F;",
    "`": "&#x60;",
    "=": "&#x3D;"
};

function escapeHtml(string) {
    return String(string).replace(/[&<>"'`=\/]/g, s => entityMap[s]);
}

function lookup(name, contexts) {
    if (name === ".") {
        return contexts[0];
    }
    const parts = name.split(".");
    for (let i = 0; i < contexts.length; i++) {
        let value = contexts[i];
        if (value !== null && value !== undefined) {
            let found = true;
            for (let j = 0; j < parts.length; j++) {
                if (value !== null && value !== undefined && typeof value === "object" && parts[j] in value) {
                    value = value[parts[j]];
                } else {
                    found = false;
                    break;
                }
            }
            if (found) {
                return value;
            }
        }
    }
    return undefined;
}

function isFalsy(value) {
    return Array.isArray(value) ? value.length === 0 : !value;
}

// jeden prechod šablónou: sekcia {{#x}}..{{/x}} / {{^x}}..{{/x}}, komentár {{! }}, {{{x}}} (bez escapovania), {{x}}
// (už vložené hodnoty sa znova nespracúvajú, takže "{{" v obsahu článku či komentára nič nepokazí)
const tagRegex = /\{\{([#^])\s*([^}\s]+)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}|\{\{![\s\S]*?\}\}|\{\{\{\s*([^}]+?)\s*\}\}\}|\{\{\s*([^}]+?)\s*\}\}/g;

function renderTemplate(template, contexts) {
    return template.replace(tagRegex, (match, type, name, inner, rawName, escName) => {
        if (type) {
            const value = lookup(name, contexts);
            if (type === "^") {
                return isFalsy(value) ? renderTemplate(inner, contexts) : "";
            }
            if (isFalsy(value)) {
                return "";
            }
            if (Array.isArray(value)) {
                return value.map(item => renderTemplate(inner, [item, ...contexts])).join("");
            }
            if (typeof value === "object") {
                return renderTemplate(inner, [value, ...contexts]);
            }
            return renderTemplate(inner, contexts);
        }
        if (rawName !== undefined) {
            const val = lookup(rawName.trim(), contexts);
            return val === undefined || val === null ? "" : String(val);
        }
        if (escName !== undefined) {
            const val = lookup(escName.trim(), contexts);
            return val === undefined || val === null ? "" : escapeHtml(val);
        }
        return ""; // komentár
    });
}

const Mustache = {
    render(template, view) {
        return renderTemplate(template, [view]);
    }
};

export default Mustache;