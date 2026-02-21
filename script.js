document.addEventListener('DOMContentLoaded', async () => {
    console.log("Script Logic Loaded: PROTOTYPE v10 (MyBCA Support)");

    const input = document.getElementById('dataInput');
    const resultName = document.getElementById('resultName');
    const resultNominal = document.getElementById('resultNominal');
    const singleResultDiv = document.getElementById('singleResult');
    const multiResultDiv = document.getElementById('multiResult');
    const resultList = document.getElementById('resultList');

    // Default configuration (Fallback)
    let config = {
        keywords_to_remove: [
            "TRANSFER", "DARI", "KE", "SEBESAR", "TANGGAL", "JAM",
            "SALDO", "MUTASI", "KETERANGAN", "CAB", "PENDOR",
            "E-BANKING", "DB", "CR", "TRSF", "BERITA", "NO", "REF",
            "TRANSAKSI", "VALAS", "KURS", "M-BCA", "SWITCHING",
            "BI-FAST", "DR", "GOPAY", "BANK", "TRANSFE",
            "ESPAY", "DEBIT", "INDONE", "INDONESIA",
            "ID"
        ],
        name_prefix_keywords: ["DARI", "KE", "NAMA", "PENDOR"],
    };

    let keywordsRegex = null;

    function compileKeywords() {
        if (config.keywords_to_remove && config.keywords_to_remove.length > 0) {
            const escaped = config.keywords_to_remove.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
            keywordsRegex = new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi');
        }
    }

    try {
        const response = await fetch('data.json');
        if (response.ok) {
            const loadedConfig = await response.json();
            if (loadedConfig.keywords_to_remove) {
                const combined = [...new Set([...config.keywords_to_remove, ...loadedConfig.keywords_to_remove])];
                loadedConfig.keywords_to_remove = combined;
            }
            config = { ...config, ...loadedConfig };
        }
    } catch (e) {
        console.warn("Could not load data.json, using default config.", e);
    } finally {
        compileKeywords();
    }

    // LISTENER
    let debounceTimer;
    input.addEventListener('input', () => {
        const text = input.value;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            if (text && text.trim()) {
                processInput(text);
            } else {
                resetUI();
            }
        }, 300);
    });

    const clearBtn = document.getElementById('clearBtn');
    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            input.value = '';
            resetUI();
            input.focus();
            clearBtn.style.borderColor = "#fff";
            setTimeout(() => clearBtn.style.borderColor = "", 200);
        });
    }

    document.getElementById('copyBtn').addEventListener('click', async () => {
        const rows = document.querySelectorAll('#resultList tr');
        if (rows.length === 0) return;
        let textToCopy = "";
        rows.forEach(row => {
            textToCopy += `${row.cells[0].innerText}\t${row.cells[1].innerText}\n`;
        });
        try {
            await navigator.clipboard.writeText(textToCopy);
            const btn = document.getElementById('copyBtn');
            const originalHTML = btn.innerHTML;
            btn.innerHTML = "COPIED!";
            setTimeout(() => {
                btn.innerHTML = originalHTML;
            }, 2000);
        } catch (err) { }
    });

    // STATE
    const allTransactions = [];

    function processInput(text) {
        if (!text || !text.trim()) return false;

        let newTransactions = [];
        const upper = text.toUpperCase();

        // 1. KlikBCA Vertical Block (Must have standalone 0000 or 0998 lines)
        // STRICT CHECK: Avoid matching "0000" simply found inside "100000.00"
        const hasKlikBCAAnchor = /(?:^|\n)\s*(0000|0998)\s*(?:\n|$)/.test(text);

        if (hasKlikBCAAnchor && upper.includes("CR")) {
            updateSourceBadge("KlikBCA (Vertical)");
            newTransactions = parseKlikBCA_Vertical(text);
        }
        // 2. MyBCA (Strict Check or Fallback)
        else {
            updateSourceBadge("MyBCA");
            newTransactions = parseMyBCA(text);
        }

        if (newTransactions.length > 0) {
            allTransactions.length = 0;
            allTransactions.push(...newTransactions);
            updateMulti(allTransactions);
            return true;
        }
        return false;
    }

    function parseMyBCA(text) {
        const lines = text.split(/\n/);
        const results = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.length < 5) continue;
            const upper = line.toUpperCase();

            // FILTER: Skip Debit Transactions (DB)
            if (upper.includes("TRSF E-BANKING DB")) continue;

            // Broad check
            if (!upper.includes("IDR") && !upper.includes("RP")) continue;

            const parsed = parseLineMyBCA(line);
            if (parsed) results.push(parsed);
        }
        return results;
    }

    function parseLineMyBCA(line) {
        let amountMatch = line.match(/(?:IDR|RP)\s*([\d,.]+)/i);
        if (!amountMatch) return null;

        let rawAmount = amountMatch[1];
        if (!isValidAmount(rawAmount)) return null;

        let fullMatch = amountMatch[0];
        let description = line.split(fullMatch)[0];
        let cleanNameVal = cleanDescription(description);

        if (!cleanNameVal) cleanNameVal = description.trim() || "UNKNOWN";

        return {
            name: cleanNameVal,
            nominal: rawAmount
        };
    }

    /* 
       KLIKBCA VERTICAL PARSER v9 (CDM Support)
       - Scans UPWARDS from 0000 or 0998 (CDM) to find Name.
       - Handles TRFDN priority.
       - Cleans mixed alphanumeric junk.
    */
    function parseKlikBCA_Vertical(text) {
        const lines = text.split(/\n/).map(l => l.trim()).filter(l => l);
        const results = [];
        let lastTxEndIndex = 0;

        for (let i = 0; i < lines.length; i++) {
            // ANCHOR: 0000 (Transfer) or 0998 (CDM)
            if (lines[i] === "0000" || lines[i] === "0998") {
                // ANCHOR FOUND
                if (i + 1 < lines.length) {
                    const amount = lines[i + 1];

                    // CHECK FOR DEBIT (DB) at i+2
                    if (i + 2 < lines.length) {
                        const typeLine = lines[i + 2].toUpperCase();
                        if (typeLine === "DB") {
                            // SKIP DEBIT
                            lastTxEndIndex = i + 3;
                            continue;
                        }
                    }

                    if (isValidAmount(amount)) {
                        // Gather potential name lines (max 3 lines up)
                        const potentialLines = [];
                        for (let k = i - 1; k >= lastTxEndIndex && k >= i - 3; k--) {
                            potentialLines.unshift(lines[k]);
                        }

                        let bestName = "";

                        // PRIORITY: Check for TRFDN line
                        const trfdnLine = potentialLines.find(l => l.toUpperCase().includes("TRFDN"));

                        if (trfdnLine) {
                            bestName = trfdnLine.replace(/TRFDN[-\s]*/gi, "").trim();
                            bestName = cleanDescription(bestName);
                        } else {
                            // FALLBACK: Join lines and clean 
                            const joined = potentialLines.join(" ");
                            bestName = cleanDescription(joined);
                        }

                        // Last resort cleanup
                        if (!bestName && potentialLines.length > 0) {
                            const fallback = potentialLines[potentialLines.length - 1];
                            if (fallback) bestName = cleanDescription(fallback) || fallback.replace(/[0-9]/g, '').trim();
                        }

                        if (!bestName) bestName = "UNKNOWN";

                        results.push({
                            name: bestName,
                            nominal: amount
                        });
                    }

                    lastTxEndIndex = i + 2;
                }
            }
        }
        return results;
    }

    function isValidAmount(str) {
        if (!str) return false;
        // Must contain digit
        if (!/\d/.test(str)) return false;
        // Exclude dates/times
        if (str.includes("/")) return false;
        if (str.includes(":")) return false;
        // Exclude purely alpha strings
        if (/^[a-zA-Z\s]+$/.test(str)) return false;
        return true;
    }

    function cleanDescription(desc) {
        if (!desc) return "";
        let clean = desc.toUpperCase();

        // 1. Remove Bank Specific Headers
        clean = clean.replace(/SETORAN\s+VIA\s+CDM/g, " "); // Remove Header
        clean = clean.replace(/TRSF\s+E-BANKING\s+CR/g, " ");
        clean = clean.replace(/TRANSFER\s+E-BANKING/g, " ");
        clean = clean.replace(/BI[- ]FAST\s+DR/g, " ");
        clean = clean.replace(/BI[- ]FAST/g, " ");

        // Remove junk lines
        clean = clean.replace(/ESPAY\s+DEBIT\s+INDONE\w*/g, " ");
        clean = clean.replace(/\bPEND\b/g, " ");

        // 2. Remove "TRFDN-" prefix 
        clean = clean.replace(/TRFDN[-\s]*/g, " ");

        // 3. Robust Dash Removal
        clean = clean.replace(/\s*-\s*/g, " ");

        // 4. Remove Date patterns
        clean = clean.replace(/\b\d{1,2}\s+[A-Z]{3,}\s+\d{4}\b/g, " ");
        clean = clean.replace(/\d{2}\/\d{2}\/\d{4}/g, " ");
        // Remove 15/02 WSID:... pattern specific to CDM
        clean = clean.replace(/\d{2}\/\d{2}\s+WSID:[\w]+\s*/g, " ");
        clean = clean.replace(/\d{2}\/\d{2}/g, " ");

        // 5. Remove Codes / Slash patterns
        clean = clean.replace(/\S+\/\S+/g, " "); // 1502/FTSCY...

        // 6. Remove Mixed Alphanumeric Codes (e.g. ZP4P1)
        clean = clean.replace(/\b\w*\d\w*\b/g, " ");

        // 7. Remove standalone floats (amounts)
        clean = clean.replace(/\b\d+\.\d+\b/g, " ");

        // 8. Remove ID patterns
        clean = clean.replace(/\bID\s*\d+\w*\b/g, " ");

        // 9. Remove non-alpha (Allow spaces, simple punctuation)
        clean = clean.replace(/[^A-Z\s'&.]/g, " ");

        // 10. Fallback Config Clean
        if (keywordsRegex) {
            clean = clean.replace(keywordsRegex, " ");
        }

        // 11. CRITICAL FIX: Remove Leading/Trailing Dots and Non-Word Characters
        // This removes the ". NAME" issue reported
        clean = clean.replace(/^[.\s-]+/g, "");
        clean = clean.replace(/[.\s-]+$/g, "");

        return clean.replace(/\s+/g, " ").trim();
    }

    function updateMulti(list) {
        document.getElementById('emptyState').style.display = 'none';
        singleResultDiv.style.display = 'none';
        multiResultDiv.style.display = 'block';

        updateStats(list);
        resultList.textContent = '';
        const fragment = document.createDocumentFragment();

        list.forEach(item => {
            const row = document.createElement('tr');
            const tdName = document.createElement('td');
            tdName.textContent = item.name || "UNKNOWN";
            const tdNom = document.createElement('td');
            tdNom.textContent = item.nominal;
            row.appendChild(tdName);
            row.appendChild(tdNom);
            fragment.appendChild(row);
        });

        resultList.appendChild(fragment);
    }

    function updateStats(list) {
        const count = list.length;
        let total = 0;
        for (let i = 0; i < count; i++) {
            let clean = list[i].nominal;

            // CLEANUP: Only allow digits, dots, commas, minuses
            clean = clean.replace(/[^0-9,.-]/g, '');

            // LOGIC: Determine format (IDR vs US)
            // CASE 1: Both separators exist (e.g. 10.000,00 or 10,000.00)
            if (clean.includes('.') && clean.includes(',')) {
                if (clean.lastIndexOf(',') > clean.lastIndexOf('.')) {
                    // IDR Format: 10.000,00 -> 10000.00
                    clean = clean.replace(/\./g, '').replace(',', '.');
                } else {
                    // US Format: 10,000.00 -> 10000.00
                    clean = clean.replace(/,/g, '');
                }
            }
            // CASE 2: Only Comma (e.g. 500,00 or 10,000)
            else if (clean.includes(',')) {
                // If it ends with ,xx (1-2 digits), assume IDR Decimal
                if (/,\d{1,2}$/.test(clean)) {
                    clean = clean.replace(',', '.');
                } else {
                    // Assume Thousands separator
                    clean = clean.replace(/,/g, '');
                }
            }
            // CASE 3: Only Dot (e.g. 10.000 or 10.5)
            else if (clean.includes('.')) {
                // Count dots
                const dotCount = (clean.match(/\./g) || []).length;
                if (dotCount > 1) {
                    // Multiple dots -> Certainly thousands (1.000.000)
                    clean = clean.replace(/\./g, '');
                } else {
                    // Single dot.
                    // If 3 digits after last dot, assume thousands (IDR 10.000)
                    // unless it matches small decimal patterns, but 3 digits is strong IDR hint
                    const parts = clean.split('.');
                    if (parts[1].length === 3) {
                        clean = clean.replace(/\./g, '');
                    }
                    // Else assume decimal (10.50)
                }
            }

            const val = parseFloat(clean);
            if (!isNaN(val)) total += val;
        }

        animateValue('totalCount', 0, count, 1000, false);
        animateValue('totalNominal', 0, total, 1000, true);
    }

    const activeAnimations = {};

    function animateValue(id, start, end, duration, isCurrency) {
        const obj = document.getElementById(id);
        if (!obj) return;
        if (activeAnimations[id]) cancelAnimationFrame(activeAnimations[id]);

        obj.classList.add('counting');
        let startTimestamp = null;
        const easeOutQuart = (x) => 1 - Math.pow(1 - x, 4);

        const step = (timestamp) => {
            if (!startTimestamp) startTimestamp = timestamp;
            const progress = Math.min((timestamp - startTimestamp) / duration, 1);
            const easeProgress = easeOutQuart(progress);
            const current = start + (end - start) * easeProgress;

            if (isCurrency) {
                obj.textContent = current.toLocaleString('id-ID', {
                    minimumFractionDigits: 0,
                    maximumFractionDigits: 0
                });
            } else {
                obj.textContent = Math.floor(current);
            }

            if (progress < 1) {
                activeAnimations[id] = window.requestAnimationFrame(step);
            } else {
                if (isCurrency) {
                    obj.textContent = end.toLocaleString('id-ID', {
                        minimumFractionDigits: 0,
                        maximumFractionDigits: 0
                    });
                } else {
                    obj.textContent = end;
                }
                obj.classList.remove('counting');
                delete activeAnimations[id];
            }
        };
        activeAnimations[id] = window.requestAnimationFrame(step);
    }

    function resetUI() {
        allTransactions.length = 0;
        resultName.textContent = '-';
        resultNominal.textContent = '-';
        document.getElementById('totalCount').textContent = '0';
        document.getElementById('totalNominal').textContent = '0';
        singleResultDiv.style.display = 'none';
        multiResultDiv.style.display = 'none';
        document.getElementById('emptyState').style.display = 'flex';
        if (resultList) resultList.innerHTML = '';
        const badge = document.getElementById('sourceBadge');
        if (badge) {
            badge.textContent = '';
            badge.style.display = 'none';
        }
    }

    function updateSourceBadge(source) {
        const badge = document.getElementById('sourceBadge');
        if (badge) {
            badge.style.display = 'inline-flex';
            badge.textContent = `SOURCE: ${source}`;
            badge.style.color = '';
            badge.style.borderColor = '';
            badge.style.background = '';
            if (source.includes("KlikBCA")) {
                badge.setAttribute("data-source", "klikbca");
            } else {
                badge.setAttribute("data-source", "mybca");
            }
        }
    }
});
