// PSD → Pixi TextStyle — UXP-порт psd2pixi-textstyle.jsx
// Дамп стилів активного текстового шару в JSON у форматі опцій PixiJS v8 TextStyle.
// Підтримує: Gradient Overlay (linear/radial), Color Overlay, Stroke (суцільний і градієнтний),
// Drop Shadow, шрифт (сім'я/жирність/курсив), розмір, трекінг, вирівнювання, міжрядковий, wordWrap.
// Несумісні з Pixi ефекти (Bevel, Inner/Outer Glow, Satin...) показуються попередженнями в панелі.

const { app, action } = require("photoshop");
const uxp = require("uxp");

const elOut = document.getElementById("out");
const elWarns = document.getElementById("warns");
const elStatus = document.getElementById("status");
const btnDump = document.getElementById("btnDump");
const btnCopy = document.getElementById("btnCopy");
const btnSave = document.getElementById("btnSave");

let lastJSON = null;
let lastBaseName = "textstyle";

function setStatus(msg, cls) {
    elStatus.textContent = msg || "";
    elStatus.className = cls || "";
}

function setEnabled(el, on) {
    el.disabled = !on;
}

function round(v, dp) {
    const m = Math.pow(10, dp === undefined ? 2 : dp);
    return Math.round(v * m) / m;
}

// batchPlay повертає unit-значення як {_unit, _value}, enum як {_enum, _value}
function uv(x) {
    return (x && typeof x === "object" && "_value" in x) ? x._value : x;
}

function colorToHex(cd) {
    function h(v) {
        v = Math.round(uv(v) || 0);
        if (v < 0) v = 0; if (v > 255) v = 255;
        const s = v.toString(16);
        return s.length < 2 ? "0" + s : s;
    }
    // grain = green, так, серйозно
    return "#" + h(cd.red) + h(cd.grain) + h(cd.blue);
}

// "#rrggbb" + альфа -> "rgba(...)": альфа вшивається прямо в колір стопа
function hexWithAlpha(hex, alpha) {
    if (alpha === undefined || alpha >= 1) return hex;
    const n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + ", " + ((n >> 8) & 255) + ", " + (n & 255) + ", " + round(alpha, 3) + ")";
}

async function getActiveLayerDesc() {
    const r = await action.batchPlay([{
        _obj: "get",
        _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }]
    }], {});
    return r[0];
}

// Перший увімкнений ефект: спершу multi-версія (PS 2021+), потім одиночна
function firstEnabled(lfx, singleKey, multiKey) {
    const list = lfx[multiKey];
    if (Array.isArray(list)) {
        for (const d of list) {
            if (d && d.enabled) return d;
        }
    }
    const d2 = lfx[singleKey];
    if (d2 && (d2.enabled === undefined || d2.enabled)) return d2;
    return null;
}

// Скільки екземплярів ефекту увімкнено (PS 2021+ дозволяє кілька копій)
function countEnabled(lfx, multiKey) {
    const list = lfx[multiKey];
    if (!Array.isArray(list)) return 0;
    return list.filter(d => d && d.enabled).length;
}

// blend mode ефекту: Pixi рендерить усе як normal
function checkBlendMode(desc, warnings, label, tolerated) {
    const mode = uv(desc.mode);
    if (mode && mode !== "normal" && !(tolerated || []).includes(mode)) {
        warnings.push(label + ' uses blend mode "' + mode + '" — Pixi renders everything as normal, the result may look different');
    }
}

// CSS-жирність із назви стилю шрифту PS ("Bold Italic", "SemiBold", ...)
function weightFromStyle(styleName) {
    const s = (styleName || "").toLowerCase();
    if (s.indexOf("black") >= 0 || s.indexOf("heavy") >= 0) return "900";
    if (s.indexOf("extrabold") >= 0 || s.indexOf("extra bold") >= 0 || s.indexOf("ultra") >= 0) return "800";
    if (s.indexOf("semibold") >= 0 || s.indexOf("semi bold") >= 0 || s.indexOf("demi") >= 0) return "600";
    if (s.indexOf("bold") >= 0) return "bold";
    if (s.indexOf("medium") >= 0) return "500";
    if (s.indexOf("light") >= 0) return "300";
    if (s.indexOf("thin") >= 0 || s.indexOf("hairline") >= 0) return "100";
    return "normal";
}

// Читає PS-градієнт (з Gradient Overlay або градієнтного Stroke) у формат Pixi.
// Pixi v8 FillGradient вміє тільки linear і radial. overallAlpha домножується в стопи.
function readGradient(desc, warnings, label, overallAlpha) {
    let gradType = uv(desc.type) || "linear";
    if (gradType !== "linear" && gradType !== "radial") {
        warnings.push('Gradient type "' + gradType + '" in ' + label + " — Pixi only supports linear and radial, exported as linear");
        gradType = "linear";
    }

    const angleDeg = uv(desc.angle) != null ? uv(desc.angle) : 90;
    const reverse = !!desc.reverse;
    const grad = desc.gradient;

    let stops = (grad.colors || []).map(cDesc => ({
        offset: round(cDesc.location / 4096, 3),
        color: colorToHex(cDesc.color)
    }));
    stops.sort((a, b) => a.offset - b.offset);

    // прозорість градієнта (окремі стопи альфи в PS)
    let alphaStops = (grad.transparency || []).map(tDesc => ({
        offset: round(tDesc.location / 4096, 3),
        alpha: round(uv(tDesc.opacity) / 100, 3)
    }));
    alphaStops.sort((a, b) => a.offset - b.offset);

    if (reverse) {
        stops = stops.reverse().map(s => ({ offset: round(1 - s.offset, 3), color: s.color }));
        alphaStops = alphaStops.reverse().map(s => ({ offset: round(1 - s.offset, 3), alpha: s.alpha }));
    }

    // альфа на довільному offset (лінійна інтерполяція між стопами прозорості)
    function alphaAt(off) {
        if (!alphaStops.length) return 1;
        if (off <= alphaStops[0].offset) return alphaStops[0].alpha;
        for (let i = 0; i < alphaStops.length - 1; i++) {
            const a = alphaStops[i], b = alphaStops[i + 1];
            if (off <= b.offset) {
                const t = (b.offset - a.offset) ? (off - a.offset) / (b.offset - a.offset) : 0;
                return a.alpha + (b.alpha - a.alpha) * t;
            }
        }
        return alphaStops[alphaStops.length - 1].alpha;
    }

    if (alphaStops.length) {
        const orphan = alphaStops.some(as => stops.every(s => Math.abs(s.offset - as.offset) > 0.02));
        if (orphan) {
            warnings.push("Transparency stops in " + label + " don't line up with color stops — alpha was interpolated, the transition shape is approximate");
        }
    }

    // Чистка сміттєвих стопів: у PSD часто лежать невидимі дублікати один на одному.
    // Більше 2 стопів на одному offset не мають сенсу: на краю градієнта працює
    // тільки крайній, усередині перший+останній дають жорсткий перехід.
    const beforeClean = stops.length;
    const cleaned = [];
    for (let i = 0; i < stops.length; i++) {
        const group = [stops[i]];
        while (i + 1 < stops.length && Math.abs(stops[i + 1].offset - group[0].offset) < 0.005) {
            group.push(stops[++i]);
        }
        if (group.length === 1) { cleaned.push(group[0]); continue; }
        if (group[0].offset <= 0.005) cleaned.push(group[group.length - 1]);
        else if (group[0].offset >= 0.995) cleaned.push(group[0]);
        else { cleaned.push(group[0]); cleaned.push(group[group.length - 1]); }
    }
    stops = cleaned;
    if (stops.length < beforeClean) {
        warnings.push(label + ": removed " + (beforeClean - stops.length) + " stacked duplicate stop(s) at the same position — check the gradient visually");
    }

    const mul = overallAlpha === undefined ? 1 : overallAlpha;
    const colorStops = stops.map(s => {
        let a = round(alphaAt(s.offset) * mul, 2);
        if (a >= 0.99) a = 1; // шум типу 0.996 із стопів прозорості — це фактично 1
        return { offset: s.offset, color: hexWithAlpha(s.color, a) };
    });

    if (gradType === "radial") {
        return {
            type: "radial",
            center: { x: 0.5, y: 0.5 },
            innerRadius: 0,
            outerCenter: { x: 0.5, y: 0.5 },
            outerRadius: 0.5,
            colorStops: colorStops
        };
    }
    // напрямок: PS кут (y-вгору, проти год.) -> нормалізовані start/end (y-вниз)
    // (нюанс Pixi: вертикальний градієнт кладеться по-рядково, інші кути — на весь блок)
    const rad = angleDeg * Math.PI / 180;
    const dx = Math.cos(rad), dy = -Math.sin(rad);
    return {
        type: "linear",
        start: { x: round(0.5 - dx / 2, 3), y: round(0.5 - dy / 2, 3) },
        end:   { x: round(0.5 + dx / 2, 3), y: round(0.5 + dy / 2, 3) },
        colorStops: colorStops
    };
}

function buildResult(ld, doc) {
    const warnings = [];
    const pxPerPt = doc.resolution / 72;

    // повний набір опцій TextStyle із дефолтами Pixi
    const style = {
        fontFamily: "Arial",
        fontSize: 26,
        fontStyle: "normal",
        fontVariant: "normal",
        fontWeight: "normal",
        align: "left",
        letterSpacing: 0,
        lineHeight: 0,
        leading: 0,
        padding: 0,
        textBaseline: "alphabetic",
        whiteSpace: "pre",
        breakWords: false,
        trim: false,
        wordWrap: false,
        wordWrapWidth: 100
    };

    // ---------- Текст: шрифт, розмір, трекінг, абзац ----------
    let fontSizePx = null;
    let textColor = null;
    const tk = ld.textKey;
    if (tk) {
        try {
            const ts = tk.textStyleRange[0].textStyle;

            style.fontFamily = ts.fontName || ts.fontPostScriptName || style.fontFamily;

            const styleName = ts.fontStyleName || "";
            if (/italic|oblique/i.test(styleName)) style.fontStyle = "italic";
            style.fontWeight = weightFromStyle(styleName);
            if (uv(ts.fontCaps) === "smallCaps") style.fontVariant = "small-caps";

            let sizePt = uv(ts.impliedFontSize);
            if (sizePt === undefined || sizePt === null) {
                sizePt = uv(ts.size);
                // якщо шар трансформований, розмір треба домножити на yy
                if (sizePt != null && tk.transform) {
                    sizePt *= tk.transform.yy;
                }
            }
            if (sizePt != null) {
                fontSizePx = sizePt * pxPerPt;
                style.fontSize = round(fontSizePx, 1);
            }

            const tracking = ts.tracking;
            if (tracking && fontSizePx) {
                style.letterSpacing = round(tracking / 1000 * fontSizePx, 2);
            }

            // міжрядковий: auto -> 0 (Pixi сам порахує), фіксований -> px
            if (ts.autoLeading === false && uv(ts.leading) != null) {
                style.lineHeight = round(uv(ts.leading) * pxPerPt, 1);
            }

            // вирівнювання абзацу
            try {
                const align = uv(tk.paragraphStyleRange[0].paragraphStyle.alignType
                    || tk.paragraphStyleRange[0].paragraphStyle.align);
                if (align) {
                    style.align = align.indexOf("justify") === 0 ? "justify"
                        : (align === "center" || align === "right") ? align : "left";
                }
            } catch (eAl) {}

            // paragraph text (бокс) -> wordWrap за шириною бокса
            try {
                const shape = tk.textShape && tk.textShape[0];
                if (shape && uv(shape.char) === "box" && shape.bounds) {
                    const w = (uv(shape.bounds.right) - uv(shape.bounds.left)) * pxPerPt;
                    if (w > 0) {
                        style.wordWrap = true;
                        style.wordWrapWidth = round(w, 0);
                    }
                }
            } catch (eSh) {}

            // колір самого тексту — стане fill, якщо нема Gradient/Color Overlay
            if (ts.color) textColor = colorToHex(ts.color);
        } catch (eTxt) {
            warnings.push("Failed to read textKey: " + eTxt);
        }
    } else {
        warnings.push("Active layer is not a text layer — font/size not read");
    }

    // ---------- Layer effects ----------
    const lfx = ld.layerEffects;
    let fxScale = 1;
    if (!lfx) {
        warnings.push("Layer has no layer effects");
    } else {
        const sc = uv(lfx.scale);
        if (sc != null) fxScale = sc / 100;

        // --- Gradient Overlay -> fill ---
        const gf = firstEnabled(lfx, "gradientFill", "gradientFillMulti");
        if (gf) {
            try {
                const gfCount = countEnabled(lfx, "gradientFillMulti");
                if (gfCount > 1) {
                    warnings.push(gfCount + " Gradient Overlay effects are enabled — only the FIRST one was exported; if the colors look wrong, it's probably the other one");
                }
                checkBlendMode(gf, warnings, "Gradient Overlay");
                const gradOpacity = uv(gf.opacity) != null ? uv(gf.opacity) / 100 : 1;
                style.fill = readGradient(gf, warnings, "Gradient Overlay", gradOpacity);
            } catch (eG) { warnings.push("Failed to read Gradient Overlay: " + eG); }
        }

        // --- Color Overlay -> суцільний fill (якщо нема градієнта) ---
        const so = firstEnabled(lfx, "solidFill", "solidFillMulti");
        if (so) {
            try {
                checkBlendMode(so, warnings, "Color Overlay");
                const soColor = colorToHex(so.color);
                const soOpacity = uv(so.opacity) != null ? uv(so.opacity) / 100 : 1;
                if (style.fill) {
                    warnings.push("Both Gradient Overlay and Color Overlay are enabled — Pixi has a single fill; the gradient was exported, check which effect is actually visible in PS");
                } else {
                    style.fill = soOpacity < 1 ? { color: soColor, alpha: round(soOpacity, 3) } : soColor;
                }
            } catch (eSO) { warnings.push("Failed to read Color Overlay: " + eSO); }
        }

        // --- Stroke -> stroke ---
        const fx = firstEnabled(lfx, "frameFX", "frameFXMulti");
        if (fx) {
            try {
                const fxCount = countEnabled(lfx, "frameFXMulti");
                if (fxCount > 1) {
                    warnings.push(fxCount + " Stroke effects are enabled — only the first one was exported");
                }
                checkBlendMode(fx, warnings, "Stroke");
                const strokeSize = uv(fx.size) * fxScale;
                const styleStr = uv(fx.style) || "outsetFrame";
                const paint = uv(fx.paintType) || "solidColor";
                const strokeOpacity = uv(fx.opacity) != null ? uv(fx.opacity) / 100 : 1;

                const stroke = {
                    color: "#000000",
                    // StrokeStyle у Pixi має alignment, але для Text (canvas) він не працює:
                    // обводка завжди по центру контуру й малюється під заливкою, тому x2
                    width: round(styleStr === "outsetFrame" ? strokeSize * 2 : strokeSize, 2),
                    alpha: round(strokeOpacity, 3),
                    // без round-join гострі кути літер дають "шипи" (miter)
                    join: "round",
                    cap: "round",
                    miterLimit: 10
                };
                if (paint === "solidColor") {
                    stroke.color = colorToHex(fx.color);
                } else if (paint === "gradientFill") {
                    // Pixi v8: stroke.fill приймає FillGradient — обводка градієнтом підтримується
                    delete stroke.color;
                    stroke.fill = readGradient(fx, warnings, "Stroke");
                } else {
                    warnings.push('Stroke with "' + paint + '" paint (pattern) — Pixi supports solid color or gradient; a pattern needs manual FillPattern setup');
                }
                if (styleStr === "insetFrame") {
                    warnings.push("Stroke position = Inside: cannot be reproduced exactly in Pixi, width taken as is");
                }
                style.stroke = stroke;
            } catch (eF) { warnings.push("Failed to read Stroke: " + eF); }
        }

        // --- Drop Shadow -> dropShadow ---
        const ds = firstEnabled(lfx, "dropShadow", "dropShadowMulti");
        if (ds) {
            try {
                // multiply у тіні — типовий для PS; для темної тіні різниця з normal мінімальна
                checkBlendMode(ds, warnings, "Drop Shadow", ["multiply"]);
                const spread = uv(ds.chokeMatte);
                if (spread) {
                    warnings.push("Drop Shadow has Spread " + round(spread, 0) + "% — Pixi has no equivalent, the shadow will be softer than in PS");
                }
                const angDeg = uv(ds.localLightingAngle) != null ? uv(ds.localLightingAngle) : 120;
                style.dropShadow = {
                    color: colorToHex(ds.color),
                    alpha: round(uv(ds.opacity) / 100, 3),
                    // PS кут = звідки світло; Pixi кут = куди падає тінь (радіани, y-вниз)
                    angle: round((180 - angDeg) * Math.PI / 180, 4),
                    blur: round(uv(ds.blur) * fxScale, 2),
                    distance: round(uv(ds.distance) * fxScale, 2)
                };
            } catch (eD) { warnings.push("Failed to read Drop Shadow: " + eD); }
        }

        // --- Несумісне з Pixi TextStyle: просто чесно попереджаємо ---
        const unsupported = {
            bevelEmboss: "Bevel & Emboss — no Pixi equivalent",
            innerGlow: "Inner Glow — no Pixi equivalent",
            outerGlow: "Outer Glow — no Pixi equivalent (can be approximated with dropShadow distance:0 + blur if no shadow is used)",
            innerShadow: "Inner Shadow — no Pixi equivalent",
            chromeFX: "Satin — no Pixi equivalent",
            patternFill: "Pattern Overlay — not in TextStyle (possible manually via fill = FillPattern)"
        };
        for (const uk in unsupported) {
            const ud = lfx[uk];
            if (ud && (ud.enabled === undefined || ud.enabled)) {
                warnings.push(unsupported[uk]);
            }
        }
    }

    // без Overlay-ефектів заливка — це просто колір тексту
    if (!style.fill && textColor) {
        style.fill = textColor;
    }

    return { style, warnings, layerName: ld.name || "" };
}

// ---------- Кнопки ----------

btnDump.addEventListener("click", async () => {
    try {
        if (!app.documents.length) {
            setStatus("No open document", "err");
            return;
        }
        setStatus("Reading layer…");
        const doc = app.activeDocument;
        const ld = await getActiveLayerDesc();
        const { style, warnings, layerName } = buildResult(ld, doc);

        lastJSON = JSON.stringify(style, null, 2);
        lastBaseName = (layerName || doc.name).replace(/[^\w\-]+/g, "_");
        elOut.textContent = lastJSON;
        elOut.classList.remove("empty");
        setEnabled(btnCopy, true);
        setEnabled(btnSave, true);

        elWarns.innerHTML = "";
        elWarns.style.display = warnings.length ? "flex" : "none";
        for (const w of warnings) {
            const d = document.createElement("div");
            d.className = "w";
            d.textContent = "⚠ " + w;
            elWarns.appendChild(d);
        }

        setStatus(warnings.length ? "Done, with warnings" : "Done", warnings.length ? "warn" : "");
    } catch (e) {
        setStatus("Error: " + e, "err");
    }
});

btnCopy.addEventListener("click", async () => {
    if (!lastJSON) return;
    try {
        await navigator.clipboard.setContent({ "text/plain": lastJSON });
        setStatus("Copied to clipboard");
    } catch (e) {
        setStatus("Copy failed: " + e, "err");
    }
});

btnSave.addEventListener("click", async () => {
    if (!lastJSON) return;
    try {
        const fsp = uxp.storage.localFileSystem;
        const file = await fsp.getFileForSaving(lastBaseName + ".pixistyle.json", {
            types: ["json"]
        });
        if (!file) return; // користувач скасував
        await file.write(lastJSON, { format: uxp.storage.formats.utf8 });
        setStatus("Saved: " + file.name);
    } catch (e) {
        setStatus("Save failed: " + e, "err");
    }
});
