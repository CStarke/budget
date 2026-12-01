/**
 * Budget Mobile App - Core Logic
 */

(function () {
  "use strict";

  // Application Version
  const APP_VERSION = "v117";

  // Centralized Storage Keys, Limits & Timings
  const STORAGE_KEYS = {
    scriptUrl: "budget_script_url",
    sheetName: "budget_sheet_name",
    hapticsEnabled: "budget_haptics_enabled",
    animationsEnabled: "budget_animations_enabled",
    accentTheme: "budget_accent_theme",
    defaultCategory: "budget_default_category",
    defaultFrom: "budget_default_from",
    defaultTo: "budget_default_to",
    roundUpUnlocked: "budget_roundup_unlocked",
    roundUpFrom: "budget_roundup_from",
    roundUpTo: "budget_roundup_to",
    optionsCat: "budget_options_cat",
    optionsFrom: "budget_options_from",
    optionsTo: "budget_options_to",
    offlineQueue: "budget_offline_queue",
    recentTxs: "budget_recent_txs",
    accountBalances: "budget_account_balances",
    quickFill: "budget_quick_fill_options",
    allTxs: "budget_all_txs",
    lastSyncAckAt: "budget_last_sync_ack_at"
  };

  const SYNC_STATE_CACHE = "budget-sync-state-v1";
  const SYNC_STATE_KEY = "./__sync_state__.json";

  const LIMITS = {
    MAX_CENTS: 99999999,
    RECENT_TXS: 6,
    ALL_TX_CHUNK: 50,
    DROPLET_COUNT: 22
  };

  const TIMINGS = {
    TOAST_MS: 3500,
    ERROR_MS: 1200,
    POST_WRITE_REFRESH_MS: 1500,
    EASTER_EGG_MS: 2000,
    SEARCH_DEBOUNCE_MS: 150,
    BURST_BTN_MS: 500,
    SW_ACK_TIMEOUT_MS: 300,
    SW_SYNC_TIMEOUT_MS: 25000
  };

  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const SYSTEM_BAR_COLORS = {
    mainPage: "#090d16",
    darkenedBackdrop: "#000000",
    modalSurface: "#111827"
  };

  const DEFAULT_OPTIONS = {
    category: ["Groceries", "Dining Out", "Utilities", "Rent/Mortgage", "Transportation", "Entertainment", "Shopping", "Health", "Subscriptions", "Misc"],
    from: ["Checking", "Credit Card", "Cash", "Savings"],
    to: ["Supermarket", "Restaurant", "Amazon", "Gas Station", "Landlord", "Utility Co", "Transfer"]
  };

  // Safe Storage Helpers
  function readStorage(key, fallback = "") {
    try {
      const val = localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      console.warn("Storage write failed:", key, e);
    }
  }

  function removeStorage(key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.warn("Storage remove failed:", key, e);
    }
  }

  function readJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed !== null && parsed !== undefined ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJsonStorage(key, value) {
    writeStorage(key, JSON.stringify(value));
  }

  let idSeq = 0;
  function generateId(prefix) {
    idSeq += 1;
    return `${prefix}_${Date.now()}_${idSeq}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function getFormattedDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getYesterdayDateStr() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return getFormattedDate(d);
  }

  function formatHumanDate(dateStr) {
    if (!dateStr) return "Today";
    let d = null;
    if (typeof dateStr === "string" && dateStr.includes("-")) {
      const parts = dateStr.split("-");
      if (parts.length === 3) {
        const parsed = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
        if (!isNaN(parsed.getTime())) d = parsed;
      }
    }
    if (!d) {
      const parsed = new Date(dateStr);
      if (!isNaN(parsed.getTime())) d = parsed;
    }
    return d ? `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}` : String(dateStr);
  }

  function formatCurrency(val) {
    return "$" + (parseFloat(val) || 0).toFixed(2);
  }

  function formatBalanceCurrency(num) {
    if (typeof num !== "number" || isNaN(num)) num = 0;
    const absVal = Math.abs(num).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return num < 0 ? `-$${absVal}` : `$${absVal}`;
  }

  function formatCentsWithCommas(cents) {
    if (!cents) return "";
    const dollars = Math.floor(cents / 100);
    const centPart = String(cents % 100).padStart(2, "0");
    return `${dollars.toLocaleString("en-US")}.${centPart}`;
  }

  function parseAtmCents(rawStr) {
    const rawDigits = String(rawStr || "").replace(/\D/g, "");
    const cents = parseInt(rawDigits, 10);
    return isNaN(cents) ? 0 : Math.min(cents, LIMITS.MAX_CENTS);
  }

  function isSameTransaction(a, b) {
    if (!a || !b) return false;
    if (a.id && b.id && a.id === b.id) return true;
    if (a.sheetName && b.sheetName && a.row && b.row && a.sheetName === b.sheetName && a.row === b.row) return true;
    const amtA = parseFloat(a.amount);
    const amtB = parseFloat(b.amount);
    if (!Number.isFinite(amtA) || !Number.isFinite(amtB)) return false;
    return a.description === b.description && Math.abs(amtA - amtB) < 0.01 && a.date === b.date;
  }

  function blurActiveElement() {
    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }
  }

  function openNativeDatePicker(inputEl) {
    if (!inputEl) return;
    if (inputEl.showPicker) {
      inputEl.showPicker();
    } else {
      inputEl.click();
    }
  }

  function bindAtmAmountInput(inputEl, onCentsChange) {
    if (!inputEl) return;
    const keepCursorEnd = () => {
      requestAnimationFrame(() => {
        const len = inputEl.value.length;
        try { inputEl.setSelectionRange(len, len); } catch (_) {}
      });
    };
    inputEl.addEventListener("input", () => {
      const cents = parseAtmCents(inputEl.value);
      inputEl.value = formatCentsWithCommas(cents);
      keepCursorEnd();
      if (onCentsChange) onCentsChange(cents);
    });
    inputEl.addEventListener("focus", () => {
      if (parseAtmCents(inputEl.value) > 0) keepCursorEnd();
    });
  }

  // Application State
  const state = {
    scriptUrl: readStorage(STORAGE_KEYS.scriptUrl, ""),
    sheetName: readStorage(STORAGE_KEYS.sheetName, "Transactions"),
    hapticsEnabled: readStorage(STORAGE_KEYS.hapticsEnabled, "true") !== "false",
    animationsEnabled: readStorage(STORAGE_KEYS.animationsEnabled, "true") !== "false",
    accentTheme: readStorage(STORAGE_KEYS.accentTheme, "emerald"),
    defaults: {
      category: readStorage(STORAGE_KEYS.defaultCategory, ""),
      from: readStorage(STORAGE_KEYS.defaultFrom, ""),
      to: readStorage(STORAGE_KEYS.defaultTo, "")
    },
    roundUp: {
      unlocked: readStorage(STORAGE_KEYS.roundUpUnlocked, "false") === "true",
      from: readStorage(STORAGE_KEYS.roundUpFrom, "Checking") || "Checking",
      to: readStorage(STORAGE_KEYS.roundUpTo, "Savings") || "Savings",
      userToggled: null
    },
    selectedDate: getFormattedDate(new Date()),
    selectedCategory: readStorage(STORAGE_KEYS.defaultCategory, ""),
    selectedFrom: readStorage(STORAGE_KEYS.defaultFrom, ""),
    selectedTo: readStorage(STORAGE_KEYS.defaultTo, ""),
    options: {
      category: readJsonStorage(STORAGE_KEYS.optionsCat, []),
      from: readJsonStorage(STORAGE_KEYS.optionsFrom, []),
      to: readJsonStorage(STORAGE_KEYS.optionsTo, [])
    }
  };

  // DOM Element Cache
  const $ = (id) => document.getElementById(id);
  const elements = {
    appThemeColorMeta: $("appThemeColor") || document.querySelector('meta[name="theme-color"]'),
    brandLogo: $("brandLogo"),
    amountCard: document.querySelector(".amount-card"),
    statusDot: $("statusDot"),
    statusText: $("statusText"),
    amountInput: $("amountInput"),
    dateDisplay: $("dateDisplay"),
    btnDateToday: $("btnDateToday"),
    btnDateYesterday: $("btnDateYesterday"),
    btnDateCustom: $("btnDateCustom"),
    customDateLabel: $("customDateLabel"),
    datePicker: $("datePicker"),
    descInput: $("descInput"),
    btnSelectCategory: $("btnSelectCategory"),
    catBtnText: $("catBtnText"),
    btnSelectFrom: $("btnSelectFrom"),
    fromBtnText: $("fromBtnText"),
    btnSelectTo: $("btnSelectTo"),
    toBtnText: $("toBtnText"),
    btnDefaultCategory: $("btnDefaultCategory"),
    defaultCatBtnText: $("defaultCatBtnText"),
    btnDefaultFrom: $("btnDefaultFrom"),
    defaultFromBtnText: $("defaultFromBtnText"),
    btnDefaultTo: $("btnDefaultTo"),
    defaultToBtnText: $("defaultToBtnText"),
    btnRoundUpToggle: $("btnRoundUpToggle"),
    roundUpSettingsField: $("roundUpSettingsField"),
    btnRoundUpFrom: $("btnRoundUpFrom"),
    roundUpFromBtnText: $("roundUpFromBtnText"),
    btnRoundUpTo: $("btnRoundUpTo"),
    roundUpToBtnText: $("roundUpToBtnText"),
    pickerOverlay: $("pickerOverlay"),
    pickerBackdrop: $("pickerBackdrop"),
    pickerList: $("pickerList"),
    btnSubmit: $("btnSubmit"),
    btnSubmitText: $("btnSubmitText"),
    toast: $("toast"),
    toastIcon: $("toastIcon"),
    toastMessage: $("toastMessage"),
    btnOpenSettings: $("btnOpenSettings"),
    btnCloseSettings: $("btnCloseSettings"),
    settingsModal: $("settingsModal"),
    scriptUrlInput: $("scriptUrlInput"),
    hapticsToggle: $("hapticsToggle"),
    animationsToggle: $("animationsToggle"),
    settingsVersion: $("settingsVersion"),
    themePalette: $("themePalette"),
    themeNameBadge: $("themeNameBadge"),
    btnSaveSettings: $("btnSaveSettings"),
    queueBadge: $("queueBadge"),
    queueCount: $("queueCount"),
    btnOpenRecent: $("btnOpenRecent"),
    btnOpenBalances: $("btnOpenBalances"),
    balancesModal: $("balancesModal"),
    btnRefreshBalances: $("btnRefreshBalances"),
    btnCloseBalances: $("btnCloseBalances"),
    balancesHeroContainer: $("balancesHeroContainer"),
    balancesHeroAmount: $("balancesHeroAmount"),
    balancesHeroSub: $("balancesHeroSub"),
    balancesList: $("balancesList"),
    balancesSyncText: $("balancesSyncText"),
    recentModal: $("recentModal"),
    btnRefreshRecent: $("btnRefreshRecent"),
    btnUndoRecent: $("btnUndoRecent"),
    recentList: $("recentList"),
    descSplitContainer: $("descSplitContainer"),
    quickWheelWrapper: $("quickWheelWrapper"),
    wheelCylinder: $("wheelCylinder"),
    btnWheelReset: $("btnWheelReset"),
    btnOpenQuickFillSettings: $("btnOpenQuickFillSettings"),
    quickFillSettingsModal: $("quickFillSettingsModal"),
    btnCloseQuickFillSettings: $("btnCloseQuickFillSettings"),
    btnAddQuickFillOption: $("btnAddQuickFillOption"),
    btnExportPresets: $("btnExportPresets"),
    btnImportPresets: $("btnImportPresets"),
    importPresetsModal: $("importPresetsModal"),
    importModalTitle: $("importModalTitle"),
    btnCloseImportPresets: $("btnCloseImportPresets"),
    importPasteView: $("importPasteView"),
    btnPasteClipboard: $("btnPasteClipboard"),
    importFallbackContainer: $("importFallbackContainer"),
    importFallbackTextarea: $("importFallbackTextarea"),
    btnSubmitFallbackImport: $("btnSubmitFallbackImport"),
    importConflictView: $("importConflictView"),
    conflictSummaryText: $("conflictSummaryText"),
    btnConflictKeepAll: $("btnConflictKeepAll"),
    btnConflictReplaceAll: $("btnConflictReplaceAll"),
    conflictList: $("conflictList"),
    btnApplyConflictResolution: $("btnApplyConflictResolution"),
    qfSortableList: $("qfSortableList"),
    qfEmptyHint: $("qfEmptyHint"),
    transactionEditorModal: $("transactionEditorModal"),
    qfEditorTitle: $("qfEditorTitle"),
    btnCloseQuickFillEditor: $("btnCloseQuickFillEditor"),
    qfTitleInput: $("qfTitleInput"),
    qfAmountInput: $("qfAmountInput"),
    qfDateField: $("qfDateField"),
    btnQfDate: $("btnQfDate"),
    qfDateText: $("qfDateText"),
    qfDatePicker: $("qfDatePicker"),
    qfCategoryHeaderLabel: $("qfCategoryHeaderLabel"),
    btnQfCategory: $("btnQfCategory"),
    qfCatBtnText: $("qfCatBtnText"),
    btnQfFrom: $("btnQfFrom"),
    qfFromBtnText: $("qfFromBtnText"),
    btnQfTo: $("btnQfTo"),
    qfToBtnText: $("qfToBtnText"),
    btnSaveQuickFillOption: $("btnSaveQuickFillOption"),
    btnDeleteQuickFillOption: $("btnDeleteQuickFillOption"),
    qfSkipRow: $("qfSkipRow"),
    qfSkipToggle: $("qfSkipToggle"),
    btnSeeAllTransactions: $("btnSeeAllTransactions"),
    allTransactionsModal: $("allTransactionsModal"),
    btnBackToRecent: $("btnBackToRecent"),
    allTxCountBadge: $("allTxCountBadge"),
    btnRefreshAllTx: $("btnRefreshAllTx"),
    allTxSearchInput: $("allTxSearchInput"),
    btnClearAllTxSearch: $("btnClearAllTxSearch"),
    btnOpenAllTxFilter: $("btnOpenAllTxFilter"),
    allTransactionsContainer: $("allTransactionsContainer"),
    allTxSentinel: $("allTxSentinel"),
    allTxFilterModal: $("allTxFilterModal"),
    btnCloseAllTxFilter: $("btnCloseAllTxFilter"),
    btnFilterStartDate: $("btnFilterStartDate"),
    filterStartDateText: $("filterStartDateText"),
    filterStartDatePicker: $("filterStartDatePicker"),
    btnFilterEndDate: $("btnFilterEndDate"),
    filterEndDateText: $("filterEndDateText"),
    filterEndDatePicker: $("filterEndDatePicker"),
    filterMinAmount: $("filterMinAmount"),
    filterMaxAmount: $("filterMaxAmount"),
    btnFilterCategory: $("btnFilterCategory"),
    filterCatText: $("filterCatText"),
    btnFilterFrom: $("btnFilterFrom"),
    filterFromText: $("filterFromText"),
    btnFilterTo: $("btnFilterTo"),
    filterToText: $("filterToText"),
    btnApplyAllTxFilters: $("btnApplyAllTxFilters"),
    btnResetAllTxFilters: $("btnResetAllTxFilters")
  };

  // =========================================================================
  // UI Chrome, Modals, Toast, Haptics & Validation Helpers
  // =========================================================================

  function syncSystemBarColors() {
    const isAllTxOpen = elements.allTransactionsModal?.classList.contains("open");
    const isAllTxFilterOpen = elements.allTxFilterModal?.classList.contains("open");
    const isBottomSheetOpen = [
      elements.recentModal,
      elements.balancesModal,
      elements.settingsModal,
      elements.quickFillSettingsModal,
      elements.transactionEditorModal,
      elements.importPresetsModal
    ].some((m) => m?.classList.contains("open"));
    const isPickerOpen = elements.pickerOverlay?.classList.contains("open");

    let topColor = SYSTEM_BAR_COLORS.mainPage;
    if (isAllTxOpen) {
      topColor = (isAllTxFilterOpen || isPickerOpen) ? SYSTEM_BAR_COLORS.darkenedBackdrop : SYSTEM_BAR_COLORS.modalSurface;
    } else if (isBottomSheetOpen || isPickerOpen) {
      topColor = SYSTEM_BAR_COLORS.darkenedBackdrop;
    }

    if (elements.appThemeColorMeta) {
      elements.appThemeColorMeta.setAttribute("content", topColor);
    }
  }

  function setModalOpen(modalEl, isOpen) {
    if (!modalEl) return;
    modalEl.classList.toggle("open", isOpen);
    syncSystemBarColors();
  }

  function bindBackdropClose(modalEl, closeFn) {
    if (!modalEl) return;
    modalEl.addEventListener("click", (e) => {
      if (e.target === modalEl) closeFn();
    });
  }

  let iosHapticSwitch = null;
  function triggerIOSHaptic() {
    try {
      if (!iosHapticSwitch && document.body) {
        iosHapticSwitch = document.createElement("input");
        iosHapticSwitch.type = "checkbox";
        iosHapticSwitch.setAttribute("switch", "");
        iosHapticSwitch.id = "ios-haptic-trigger";
        Object.assign(iosHapticSwitch.style, {
          position: "fixed",
          top: "-9999px",
          left: "-9999px",
          opacity: "0",
          pointerEvents: "none"
        });
        document.body.appendChild(iosHapticSwitch);
      }
      iosHapticSwitch?.click();
    } catch (_) {}
  }

  function haptic(pattern = 12) {
    if (!state.hapticsEnabled) return;
    if ("vibrate" in navigator && typeof navigator.vibrate === "function") {
      try { navigator.vibrate(pattern); } catch (_) {}
    }
    triggerIOSHaptic();
  }

  let toastTimer = null;
  function showToast(message, type = "success") {
    if (!elements.toast) return;
    clearTimeout(toastTimer);
    elements.toast.className = `toast visible ${type}`;
    if (elements.toastIcon) elements.toastIcon.textContent = type === "success" ? "✓" : "⚠";
    if (elements.toastMessage) elements.toastMessage.textContent = message;
    toastTimer = setTimeout(() => {
      if (elements.toast) elements.toast.className = "toast";
    }, TIMINGS.TOAST_MS);
  }

  function updateStatus(status, text) {
    if (elements.statusDot) elements.statusDot.className = `status-dot ${status}`;
    if (elements.statusText) elements.statusText.textContent = text;
  }

  function highlightError(el) {
    if (!el) return;
    el.classList.add("field-error");
    setTimeout(() => el.classList.remove("field-error"), TIMINGS.ERROR_MS);
  }

  function showValidationError(targetEl, focusEl = null) {
    haptic([20, 30, 20]);
    highlightError(targetEl);
    if (focusEl && typeof focusEl.focus === "function") focusEl.focus();
  }

  // =========================================================================
  // Date, Selector Pills & Round-Up UI Controllers
  // =========================================================================

  let currentCents = 0;

  function setDate(dateStr) {
    state.selectedDate = dateStr;
    const today = getFormattedDate(new Date());
    const yestStr = getYesterdayDateStr();
    const human = formatHumanDate(dateStr);

    elements.btnDateToday?.classList.toggle("active", dateStr === today);
    elements.btnDateYesterday?.classList.toggle("active", dateStr === yestStr);
    elements.btnDateCustom?.classList.toggle("active", dateStr !== today && dateStr !== yestStr);

    if (elements.dateDisplay) {
      if (dateStr === today) elements.dateDisplay.textContent = `Today (${human})`;
      else if (dateStr === yestStr) elements.dateDisplay.textContent = `Yesterday (${human})`;
      else elements.dateDisplay.textContent = human;
    }
    if (elements.customDateLabel) {
      elements.customDateLabel.textContent = (dateStr === today || dateStr === yestStr) ? "Custom" : human;
    }
  }

  function updateButtonDisplay(textElem, buttonElem, value, placeholder = "Select one") {
    if (!textElem || !buttonElem) return;
    const hasVal = Boolean(value && String(value).trim().length > 0);
    textElem.textContent = hasVal ? value : placeholder;
    textElem.className = hasVal ? "pill-text selected" : "pill-text placeholder";
    buttonElem.classList.toggle("has-value", hasVal);
    buttonElem.classList.toggle("active", hasVal);
  }

  function updateAllButtons() {
    updateButtonDisplay(elements.catBtnText, elements.btnSelectCategory, state.selectedCategory);
    updateButtonDisplay(elements.fromBtnText, elements.btnSelectFrom, state.selectedFrom);
    updateButtonDisplay(elements.toBtnText, elements.btnSelectTo, state.selectedTo);
    updateRoundUpUI();
  }

  function updateDefaultButtons() {
    updateButtonDisplay(elements.defaultCatBtnText, elements.btnDefaultCategory, state.defaults.category, "(None)");
    updateButtonDisplay(elements.defaultFromBtnText, elements.btnDefaultFrom, state.defaults.from, "(None)");
    updateButtonDisplay(elements.defaultToBtnText, elements.btnDefaultTo, state.defaults.to, "(None)");
  }

  function updateRoundUpSettingsUI() {
    if (elements.roundUpSettingsField) {
      elements.roundUpSettingsField.style.display = state.roundUp.unlocked ? "block" : "none";
    }
    if (elements.roundUpFromBtnText) elements.roundUpFromBtnText.textContent = state.roundUp.from || "Checking";
    if (elements.roundUpToBtnText) elements.roundUpToBtnText.textContent = state.roundUp.to || "Savings";
  }

  function isRoundUpMatchingAccounts() {
    const fromMatch = (state.selectedFrom || "").trim().toLowerCase() === (state.roundUp.from || "Checking").trim().toLowerCase();
    const toMatch = (state.selectedTo || "").trim().toLowerCase() === "spending";
    return fromMatch && toMatch;
  }

  function isRoundUpActive() {
    return state.roundUp.userToggled !== null ? state.roundUp.userToggled : isRoundUpMatchingAccounts();
  }

  function updateRoundUpUI() {
    const btn = elements.btnRoundUpToggle;
    if (!btn) return;
    if (!state.roundUp.unlocked) {
      btn.style.display = "none";
      return;
    }
    btn.style.display = "block";
    if (isRoundUpActive()) {
      const spareCents = (100 - (currentCents % 100)) % 100;
      btn.classList.remove("inactive");
      btn.textContent = `${formatCurrency(spareCents / 100)} to ${state.roundUp.to || "Savings"}`;
    } else {
      btn.classList.add("inactive");
      btn.textContent = "No round up this transaction";
    }
  }

  function getFieldOptions(field) {
    const opts = state.options[field];
    return Array.isArray(opts) && opts.length > 0 ? opts : (DEFAULT_OPTIONS[field] || []);
  }

  function isOptionAllowed(field, optionValue) {
    if (!optionValue || !String(optionValue).trim()) return false;
    const target = optionValue.trim().toLowerCase();
    return getFieldOptions(field).some((opt) => opt.trim().toLowerCase() === target);
  }

  // =========================================================================
  // Radial Chip Picker Controller
  // =========================================================================

  function evaluateAccountConflict(field, itemLower, opposingValue) {
    if (!opposingValue || opposingValue === "(None)") {
      return { isConflicting: false, isIncomeSpendingDisallowed: false };
    }
    const otherLower = opposingValue.trim().toLowerCase();
    return {
      isConflicting: itemLower === otherLower,
      isIncomeSpendingDisallowed:
        (field === "from" && itemLower === "income" && otherLower === "spending") ||
        (field === "to" && itemLower === "spending" && otherLower === "income")
    };
  }

  function applyHomescreenSelection(field, item, clearOpposing, swapConflicting) {
    const opp = field === "from" ? "to" : "from";
    const oppKey = field === "from" ? "selectedTo" : "selectedFrom";
    const curKey = `selected${field.charAt(0).toUpperCase() + field.slice(1)}`;
    const prevCur = state[curKey];

    state[curKey] = item;
    if (clearOpposing) {
      state[oppKey] = "";
    } else if (swapConflicting) {
      state[oppKey] = isOptionAllowed(opp, prevCur) ? prevCur : "";
      showToast("Swapped From and To.", "success");
    }
    if (field === "from" || field === "to") state.roundUp.userToggled = null;
    updateAllButtons();
  }

  function applyDefaultSelection(field, item, clearOpposing, swapConflicting) {
    const storageKeyMap = {
      category: STORAGE_KEYS.defaultCategory,
      from: STORAGE_KEYS.defaultFrom,
      to: STORAGE_KEYS.defaultTo
    };
    const opp = field === "from" ? "to" : "from";
    const homeKey = `selected${field.charAt(0).toUpperCase() + field.slice(1)}`;

    if (item === "(None)") {
      state.defaults[field] = "";
      removeStorage(storageKeyMap[field]);
      showToast(`Default for ${field} cleared.`, "success");
    } else if (clearOpposing || swapConflicting) {
      const prevCur = state.defaults[field];
      state.defaults[field] = item;
      writeStorage(storageKeyMap[field], item);
      state.defaults[opp] = (!clearOpposing && isOptionAllowed(opp, prevCur)) ? prevCur : "";
      if (state.defaults[opp]) writeStorage(storageKeyMap[opp], state.defaults[opp]);
      else removeStorage(storageKeyMap[opp]);
      if (swapConflicting) showToast("Swapped default From and To.", "success");
    } else {
      state.defaults[field] = item;
      writeStorage(storageKeyMap[field], item);
      showToast(`Default ${field} set to "${item}".`, "success");
    }

    updateDefaultButtons();
    if (!state[homeKey]) {
      state[homeKey] = state.defaults[field];
      updateAllButtons();
    }
  }

  function openPicker(field, isDefault = false, onSelectCallback = null, customCurrentValue = null, allowNone = true, otherFieldValue = null) {
    if (!elements.pickerList || !elements.pickerOverlay) return;
    elements.pickerList.innerHTML = "";

    const stateKey = `selected${field.charAt(0).toUpperCase() + field.slice(1)}`;
    const items = [...getFieldOptions(field)];
    let currentValue = customCurrentValue !== null
      ? customCurrentValue
      : (isDefault ? state.defaults[field] : state[stateKey]);

    if ((isDefault || onSelectCallback) && allowNone) {
      items.push("(None)");
      if (!currentValue) currentValue = "(None)";
    }

    if (items.length === 0) {
      const emptyDiv = document.createElement("div");
      emptyDiv.style.cssText = "color: var(--text-muted); font-size: 14px; padding: 10px;";
      emptyDiv.textContent = "No options available";
      elements.pickerList.appendChild(emptyDiv);
    } else {
      const fragment = document.createDocumentFragment();
      let opposingVal = "";
      if (customCurrentValue !== null) {
        opposingVal = otherFieldValue !== null
          ? (otherFieldValue || "")
          : (field === "from" ? (qfEditorState.to || "") : (qfEditorState.from || ""));
      } else if (!isDefault) {
        opposingVal = field === "from" ? state.selectedTo : (field === "to" ? state.selectedFrom : "");
      } else {
        opposingVal = field === "from" ? state.defaults.to : (field === "to" ? state.defaults.from : "");
      }

      items.forEach((item) => {
        const skipCheck = isDefault && item === "(None)";
        const { isConflicting, isIncomeSpendingDisallowed } = skipCheck
          ? { isConflicting: false, isIncomeSpendingDisallowed: false }
          : evaluateAccountConflict(field, item.trim().toLowerCase(), opposingVal);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `picker-option ${item === currentValue ? "active" : ""}`;
        if (isConflicting || isIncomeSpendingDisallowed) btn.style.opacity = "0.35";
        btn.textContent = item;

        btn.addEventListener("click", () => {
          haptic(12);
          if (onSelectCallback) {
            onSelectCallback(item);
            closePicker();
            return;
          }
          if (isDefault) {
            applyDefaultSelection(field, item, isIncomeSpendingDisallowed, isConflicting);
          } else {
            applyHomescreenSelection(field, item, isIncomeSpendingDisallowed, isConflicting);
          }
          closePicker();
        });
        fragment.appendChild(btn);
      });
      elements.pickerList.appendChild(fragment);
    }

    elements.pickerOverlay.setAttribute("aria-hidden", "false");
    setModalOpen(elements.pickerOverlay, true);
  }

  function closePicker() {
    if (!elements.pickerOverlay) return;
    elements.pickerOverlay.setAttribute("aria-hidden", "true");
    setModalOpen(elements.pickerOverlay, false);
  }

  // =========================================================================
  // Network Requests, Offline Queue & Sync Engine
  // =========================================================================

  let localMutationEpoch = 0;
  let isSyncingOptions = false;
  let isSyncingQueue = false;
  let isFetchingRecent = false;
  let isFetchingBalances = false;
  let isFetchingAllTx = false;
  let isReconcilingBootSync = false;
  let inFlightQueueIds = new Set();
  const pendingSWSyncRequests = new Map();
  let swMessageListenerBound = false;

  function buildScriptUrl(action) {
    const sep = state.scriptUrl.includes("?") ? "&" : "?";
    return `${state.scriptUrl}${sep}action=${encodeURIComponent(action)}&t=${Date.now()}`;
  }

  function applyServerSyncResponse(data, { allowRecentOverride = true } = {}) {
    if (!data || typeof data !== "object") return;
    if (data.sheetName) {
      state.sheetName = data.sheetName;
      writeStorage(STORAGE_KEYS.sheetName, data.sheetName);
    }
    if (allowRecentOverride && Array.isArray(data.recentTransactions)) {
      saveRecentTransactions(data.recentTransactions);
      reconcileAllTransactionsWithRecent(data.recentTransactions);
      if (elements.recentModal?.classList.contains("open")) renderRecentList();
    }
    if (data.balances?.success && Array.isArray(data.balances.accounts)) {
      accountBalancesData = data.balances;
      writeJsonStorage(STORAGE_KEYS.accountBalances, data.balances);
      renderBalancesUI();
    }
  }

  function ensureSWMessageListener() {
    if (swMessageListenerBound || !("serviceWorker" in navigator) || !navigator.serviceWorker?.addEventListener) return;
    swMessageListenerBound = true;
    navigator.serviceWorker.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || !msg.requestId) return;
      const pending = pendingSWSyncRequests.get(msg.requestId);

      if (msg.type === "SYNC_BATCH_ACK") {
        if (pending && !pending.acked) {
          pending.acked = true;
          clearTimeout(pending.ackTimer);
        }
        return;
      }

      if (msg.type === "SYNC_BATCH_RESULT") {
        if (pending) {
          clearTimeout(pending.ackTimer);
          clearTimeout(pending.resultTimer);
          pendingSWSyncRequests.delete(msg.requestId);
          if (msg.ok) pending.resolve(msg.data);
          else pending.reject(new Error(msg.error || "Service worker sync failed"));
          return;
        }
        if (msg.ok && Array.isArray(msg.batchIds)) {
          const settledIds = new Set(msg.batchIds);
          const remaining = getOfflineQueue().filter((it) => !settledIds.has(it.id));
          saveOfflineQueue(remaining);
          msg.batchIds.forEach((id) => inFlightQueueIds.delete(id));
          isReconcilingBootSync = false;
          updateQueueUI(true);
          applyServerSyncResponse(msg.data);
          writeStorage(STORAGE_KEYS.lastSyncAckAt, String(Date.now()));
          if (remaining.length === 0) {
            updateStatus("online", `Connected: ${state.sheetName || "Transactions"}`);
          }
        }
      }
    });
  }

  async function reconcileSWBackgroundState(epochAtStart = localMutationEpoch) {
    if (typeof caches === "undefined" || !caches?.open) {
      return { removedCount: 0, remainingCount: getOfflineQueue().length };
    }
    try {
      const cache = await caches.open(SYNC_STATE_CACHE);
      const res = await cache.match(SYNC_STATE_KEY);
      if (!res) return { removedCount: 0, remainingCount: getOfflineQueue().length };

      const syncState = await res.json();
      if (!syncState || typeof syncState !== "object") {
        return { removedCount: 0, remainingCount: getOfflineQueue().length };
      }

      const confirmedIds = new Set(
        (Array.isArray(syncState.confirmedIds) ? syncState.confirmedIds : [])
          .map((entry) => (typeof entry === "string" ? entry : entry?.id))
          .filter(Boolean)
      );

      const queue = getOfflineQueue();
      const remainingQueue = queue.filter((it) => !confirmedIds.has(it.id));
      const removedCount = queue.length - remainingQueue.length;
      if (removedCount > 0) saveOfflineQueue(remainingQueue);

      const lastAckAt = parseInt(readStorage(STORAGE_KEYS.lastSyncAckAt, "0"), 10) || 0;
      const confirmedAt = Number(syncState.confirmedAt) || 0;
      if (confirmedAt > lastAckAt && epochAtStart === localMutationEpoch && remainingQueue.length === 0) {
        applyServerSyncResponse(syncState);
        writeStorage(STORAGE_KEYS.lastSyncAckAt, String(confirmedAt));
      }
      return { removedCount, remainingCount: remainingQueue.length, syncState };
    } catch (err) {
      console.warn("Could not reconcile background sync state:", err);
      return { removedCount: 0, remainingCount: getOfflineQueue().length };
    }
  }

  async function postToScript(payload) {
    const body = JSON.stringify(payload);
    const response = await fetch(state.scriptUrl, {
      method: "POST",
      mode: "cors",
      redirect: "follow",
      // Keep sync alive across mobile PWA close/backgrounding (within browser 64KB keepalive cap)
      keepalive: body.length <= 60000,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = typeof response.json === "function" ? await response.json() : { success: true };
    if (data && data.success === false) {
      throw new Error(data.error || "Google Apps Script returned an error");
    }
    return data;
  }

  function dispatchScriptWrite(payload, batchIds = []) {
    const controller = ("serviceWorker" in navigator) ? navigator.serviceWorker?.controller : null;
    const body = JSON.stringify(payload);
    if (!controller || body.length > 60000) {
      return postToScript(payload);
    }

    ensureSWMessageListener();
    const requestId = generateId("sw");

    return new Promise((resolve, reject) => {
      const ackTimer = setTimeout(() => {
        const entry = pendingSWSyncRequests.get(requestId);
        if (!entry || entry.acked) return;
        clearTimeout(entry.resultTimer);
        pendingSWSyncRequests.delete(requestId);
        // Active SW is an older version or unresponsive; fall back to direct fetch
        postToScript(payload).then(resolve, reject);
      }, TIMINGS.SW_ACK_TIMEOUT_MS);

      const resultTimer = setTimeout(() => {
        if (!pendingSWSyncRequests.has(requestId)) return;
        pendingSWSyncRequests.delete(requestId);
        reject(new Error("Background sync timed out"));
      }, TIMINGS.SW_SYNC_TIMEOUT_MS);

      pendingSWSyncRequests.set(requestId, { acked: false, ackTimer, resultTimer, resolve, reject });
      try {
        controller.postMessage({
          type: "SYNC_BATCH",
          requestId,
          scriptUrl: state.scriptUrl,
          payload,
          batchIds
        });
      } catch (err) {
        clearTimeout(ackTimer);
        clearTimeout(resultTimer);
        pendingSWSyncRequests.delete(requestId);
        postToScript(payload).then(resolve, reject);
      }
    });
  }

  function schedulePostWriteRefresh({ includeAllTx = false, includeBalances = false } = {}) {
    setTimeout(() => {
      fetchRecentTransactionsFromSheet();
      if (includeAllTx && elements.allTransactionsModal?.classList.contains("open")) {
        fetchAllTransactionsFromSheet(false);
      }
      if (includeBalances && elements.balancesModal?.classList.contains("open")) {
        fetchAccountBalances(false);
      }
    }, TIMINGS.POST_WRITE_REFRESH_MS);
  }

  async function syncOptions(showNotification = false) {
    if (!state.scriptUrl) {
      updateStatus("", "Setup required");
      return;
    }
    if (isSyncingOptions) return;

    isSyncingOptions = true;
    const epochAtStart = localMutationEpoch;
    updateStatus("syncing", "Syncing chips...");
    try {
      const response = await fetch(buildScriptUrl("getOptions"));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data = await response.json();
      if (data?.success && data.options) {
        const optKeyMap = {
          category: STORAGE_KEYS.optionsCat,
          from: STORAGE_KEYS.optionsFrom,
          to: STORAGE_KEYS.optionsTo
        };
        for (const [field, storageKey] of Object.entries(optKeyMap)) {
          if (data.options[field]?.length > 0) {
            state.options[field] = data.options[field];
            writeJsonStorage(storageKey, data.options[field]);
          }
        }

        if (data.sheetName) {
          state.sheetName = data.sheetName;
          writeStorage(STORAGE_KEYS.sheetName, data.sheetName);
        }

        if (epochAtStart === localMutationEpoch && Array.isArray(data.recentTransactions)) {
          saveRecentTransactions(data.recentTransactions);
          if (elements.recentModal?.classList.contains("open")) renderRecentList();
        }

        updateAllButtons();
        updateStatus("online", `Connected: ${state.sheetName}`);
        if (showNotification) showToast(`Synced with ${state.sheetName}!`, "success");
      } else {
        throw new Error(data?.error || "Failed to load options");
      }
    } catch (err) {
      console.warn("Could not sync options with sheet:", err);
      updateStatus("", state.sheetName ? `Offline (${state.sheetName})` : "Disconnected");
      if (showNotification) showToast("Could not sync with Google Sheets. Check URL.", "error");
    } finally {
      isSyncingOptions = false;
    }
  }

  function getOfflineQueue() {
    return readJsonStorage(STORAGE_KEYS.offlineQueue, []);
  }

  function saveOfflineQueue(queue) {
    writeJsonStorage(STORAGE_KEYS.offlineQueue, queue);
  }

  function enqueueItem(action, payload) {
    const queue = getOfflineQueue();
    const prefix = action === "undo" ? "undo" : action === "edit" ? "edit" : "tx";
    queue.push({ id: generateId(prefix), queuedAt: Date.now(), action, ...payload });
    saveOfflineQueue(queue);
    updateQueueUI();
    return queue.length;
  }

  function updateQueueUI(forceShowAll = false) {
    const queue = getOfflineQueue();
    const visibleItems = (isReconcilingBootSync && !forceShowAll && navigator.onLine)
      ? queue.filter((it) => !it.dispatchedOnUnload)
      : queue;
    const count = visibleItems.length;
    if (elements.queueBadge) {
      elements.queueBadge.style.display = count > 0 ? "inline-flex" : "none";
      if (count > 0 && elements.queueCount) elements.queueCount.textContent = count;
    }
  }

  function buildBatchPayload(batchItems) {
    return {
      action: "batch",
      transactions: batchItems.map((item) => {
        const base = {
          clientId: item.id,
          date: item.date,
          description: item.description,
          category: item.category,
          from: item.from,
          to: item.to,
          amount: item.amount
        };
        if (item.action === "edit" || item.action === "update") {
          return {
            action: "edit",
            clientId: item.id,
            row: item.row,
            original: item.original || base,
            updated: item.updated || base
          };
        }
        return { action: item.action || "add", skip: item.skip, ...base };
      })
    };
  }

  async function processOfflineQueue(showNotification = false, { silent = false } = {}) {
    if (isSyncingQueue || !state.scriptUrl) return;

    const queue = getOfflineQueue();
    if (!queue.length) {
      isReconcilingBootSync = false;
      updateQueueUI(true);
      return;
    }
    if (!navigator.onLine) {
      isReconcilingBootSync = false;
      updateQueueUI(true);
      if (showNotification) showToast("Still offline. Will sync when connection returns.", "error");
      return;
    }

    isSyncingQueue = true;
    const allDispatchedOnly = queue.every((it) => it.dispatchedOnUnload);
    if (!silent && !allDispatchedOnly) {
      updateStatus("syncing", `Syncing queue (${queue.length})...`);
    }

    const epochAtStart = localMutationEpoch;
    const batchItems = [...queue];
    const batchIds = new Set(batchItems.map((it) => it.id));
    const batchIdList = Array.from(batchIds);
    inFlightQueueIds = new Set(batchIds);
    const payload = buildBatchPayload(batchItems);

    try {
      const data = await dispatchScriptWrite(payload, batchIdList);

      const remainingQueue = getOfflineQueue().filter((it) => !batchIds.has(it.id));
      saveOfflineQueue(remainingQueue);
      inFlightQueueIds.clear();
      isSyncingQueue = false;
      isReconcilingBootSync = false;
      updateQueueUI(true);
      writeStorage(STORAGE_KEYS.lastSyncAckAt, String(Date.now()));

      applyServerSyncResponse(data, { allowRecentOverride: epochAtStart === localMutationEpoch });
      if (!Array.isArray(data?.recentTransactions)) {
        fetchRecentTransactionsFromSheet();
      }

      if (!silent && (showNotification || batchItems.length > 1)) {
        haptic([25, 50, 25]);
        showToast(`Synced ${batchItems.length} pending change${batchItems.length === 1 ? "" : "s"} to ${state.sheetName || "Transactions"}!`, "success");
      }

      if (remainingQueue.length === 0) {
        updateStatus("online", `Connected: ${state.sheetName || "Transactions"}`);
      } else {
        updateStatus("", `${remainingQueue.length} pending sync`);
        processOfflineQueue();
      }
    } catch (err) {
      console.warn("Batch queue sync failed, will retry:", err);
      inFlightQueueIds.clear();
      isSyncingQueue = false;
      isReconcilingBootSync = false;
      updateQueueUI(true);
      if (showNotification) showToast("Could not sync queue. Check connection.", "error");
      updateStatus("", `${queue.length} pending sync`);
    }
  }

  // =========================================================================
  // Recent Transactions, Account Balances & All Transactions Data Stores
  // =========================================================================

  function getRecentTransactions() {
    return readJsonStorage(STORAGE_KEYS.recentTxs, []);
  }

  function saveRecentTransactions(txs) {
    writeJsonStorage(STORAGE_KEYS.recentTxs, txs.slice(0, LIMITS.RECENT_TXS));
  }

  function addRecentTransaction(tx) {
    const list = getRecentTransactions();
    const item = { id: generateId("rc"), timestamp: Date.now(), ...tx };
    list.unshift(item);
    saveRecentTransactions(list);
    addToAllTransactions(item);
  }

  function removeRecentTransaction(id) {
    saveRecentTransactions(getRecentTransactions().filter((item) => item.id !== id));
  }

  async function fetchRecentTransactionsFromSheet(showFeedback = false) {
    if (!state.scriptUrl) {
      if (showFeedback) showToast("Please configure Google Script URL in Settings.", "error");
      return;
    }
    if (!navigator.onLine) {
      if (showFeedback) showToast("Offline: showing saved transactions.", "info");
      return;
    }
    if (isFetchingRecent) return;

    isFetchingRecent = true;
    const epochAtStart = localMutationEpoch;
    elements.btnRefreshRecent?.classList.add("spinning");
    renderRecentList();

    try {
      const response = await fetch(buildScriptUrl("recent"));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();

      if (data?.success && Array.isArray(data.recentTransactions)) {
        if (epochAtStart === localMutationEpoch) {
          saveRecentTransactions(data.recentTransactions);
          renderRecentList();
        }
        if (showFeedback) {
          haptic(15);
          const n = data.recentTransactions.length;
          showToast(`Synced ${n} transaction${n === 1 ? "" : "s"} from Sheet.`, "info");
        }
      } else if (data?.error) {
        console.warn("Sheet returned error:", data.error);
        if (showFeedback) showToast(`Sheet: ${data.error}`, "error");
      }
    } catch (err) {
      console.warn("Failed to fetch recent transactions:", err);
      if (showFeedback) showToast("Could not connect to Sheet. Check your URL.", "error");
    } finally {
      isFetchingRecent = false;
      elements.btnRefreshRecent?.classList.remove("spinning");
      renderRecentList();
    }
  }

  function openRecentModal() {
    renderRecentList();
    setModalOpen(elements.recentModal, true);
    fetchRecentTransactionsFromSheet();
  }

  function closeRecentModal() {
    setModalOpen(elements.recentModal, false);
  }

  // Account Balances Screen
  let accountBalancesData = null;

  function loadCachedBalances() {
    accountBalancesData = readJsonStorage(STORAGE_KEYS.accountBalances, null);
  }

  function renderBalancesUI() {
    if (!elements.balancesList) return;

    const accounts = accountBalancesData?.accounts;
    if (!Array.isArray(accounts) || accounts.length === 0) {
      if (elements.balancesHeroContainer) elements.balancesHeroContainer.style.display = "none";
      elements.balancesList.innerHTML = `
        <div class="recent-empty">
          <div style="font-size: 15px; font-weight: 600; color: #ffffff; margin-bottom: 4px;">No Balances Available</div>
          <div style="font-size: 12px; color: var(--text-muted);">Tap the refresh button above to sync account balances from your sheet.</div>
        </div>`;
      return;
    }

    const data = accountBalancesData;
    if (elements.balancesHeroContainer && data.netWorth !== null && data.netWorth !== undefined) {
      elements.balancesHeroContainer.style.display = "block";
      if (elements.balancesHeroAmount) {
        elements.balancesHeroAmount.textContent = formatBalanceCurrency(data.netWorth);
        elements.balancesHeroAmount.className = "balances-hero-amount" + (data.netWorth < 0 ? " negative" : "");
      }
      if (elements.balancesHeroSub) {
        elements.balancesHeroSub.textContent = data.asOfRow ? `As of row ${data.asOfRow}` : "As of latest transaction";
      }
    } else if (elements.balancesHeroContainer) {
      elements.balancesHeroContainer.style.display = "none";
    }

    const listAccounts = accounts.filter((acc) => !acc.isNetWorth);
    const displayList = listAccounts.length > 0 ? listAccounts : accounts;

    const fragment = document.createDocumentFragment();
    displayList.forEach((acc) => {
      const item = document.createElement("div");
      item.className = "balance-item";

      const info = document.createElement("div");
      info.className = "balance-info";

      const nameRow = document.createElement("div");
      nameRow.className = "balance-name-row";

      const nameSpan = document.createElement("span");
      nameSpan.className = "balance-name";
      nameSpan.textContent = String(acc.name || "");

      const colTag = document.createElement("span");
      colTag.className = "balance-col-tag";
      colTag.textContent = `Col ${acc.column || ""}`;

      nameRow.append(nameSpan, colTag);
      info.appendChild(nameRow);

      const amtSpan = document.createElement("span");
      amtSpan.className = `balance-amount ${acc.balance < 0 ? "negative" : "positive"}`;
      amtSpan.textContent = formatBalanceCurrency(acc.balance);

      item.append(info, amtSpan);
      fragment.appendChild(item);
    });
    elements.balancesList.innerHTML = "";
    elements.balancesList.appendChild(fragment);

    if (elements.balancesSyncText) {
      let syncLabel = "Synced from Sheet";
      if (data.updatedAt) {
        try {
          const timeStr = new Date(data.updatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
          if (timeStr && timeStr !== "Invalid Date") syncLabel = `Synced today at ${timeStr}`;
        } catch (_) {}
      }
      elements.balancesSyncText.textContent = syncLabel;
    }
  }

  async function fetchAccountBalances(showFeedback = false) {
    if (!state.scriptUrl) {
      if (showFeedback) showToast("Please configure Google Script URL in Settings.", "error");
      return;
    }
    if (!navigator.onLine) {
      if (showFeedback) showToast("Offline: showing cached balances.", "info");
      return;
    }
    if (isFetchingBalances) return;

    isFetchingBalances = true;
    elements.btnRefreshBalances?.classList.add("spinning");

    try {
      const res = await fetch(buildScriptUrl("balances"));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data?.success && Array.isArray(data.accounts)) {
        accountBalancesData = data;
        writeJsonStorage(STORAGE_KEYS.accountBalances, data);
        renderBalancesUI();
        if (showFeedback) showToast(`Synced balances for ${data.accounts.length} accounts`, "success");
      } else if (data?.categories) {
        if (showFeedback) showToast("Please update Google Apps Script to enable balances.", "info");
      } else if (showFeedback) {
        showToast("Could not retrieve balances from sheet.", "info");
      }
    } catch (err) {
      console.warn("Error fetching account balances:", err);
      if (showFeedback) showToast("Could not sync balances (offline?)", "error");
    } finally {
      isFetchingBalances = false;
      elements.btnRefreshBalances?.classList.remove("spinning");
    }
  }

  function openBalancesModal() {
    loadCachedBalances();
    renderBalancesUI();
    setModalOpen(elements.balancesModal, true);
    fetchAccountBalances(false);
  }

  function closeBalancesModal() {
    setModalOpen(elements.balancesModal, false);
  }

  function createTransactionRow(item, showDate = true) {
    const row = document.createElement("div");
    row.className = "recent-item";

    const info = document.createElement("div");
    info.className = "recent-info";

    const desc = document.createElement("div");
    desc.className = "recent-desc";
    desc.textContent = item.description || "Untitled";

    const meta = document.createElement("div");
    meta.className = "recent-meta";
    const cat = item.category || "Uncategorized";
    const skipSuffix = item.skip ? " · Skipped" : "";

    if (showDate) {
      const dateDisplay = item.date ? formatHumanDate(item.date) : "Today";
      meta.textContent = `${dateDisplay} · ${cat}${skipSuffix}`;
    } else {
      const fromTo = (item.from && item.to) ? `${item.from} → ${item.to}` : (item.from || item.to || "");
      meta.textContent = `${cat}${fromTo ? ` · ${fromTo}` : ""}${skipSuffix}`;
    }
    info.append(desc, meta);

    const right = document.createElement("div");
    right.className = "recent-right";

    const amt = document.createElement("div");
    amt.className = "recent-amount";
    amt.textContent = formatCurrency(item.amount);

    const toVal = (item.to || "").trim().toLowerCase();
    const fromVal = (item.from || "").trim().toLowerCase();
    amt.style.color = toVal === "spending" ? "#f87171" : fromVal === "income" ? "#34d399" : "#facc15";

    right.appendChild(amt);
    row.append(info, right);
    row.addEventListener("click", () => openTransactionEditor(item));
    return row;
  }

  function renderRecentList() {
    if (!elements.recentList) return;
    elements.recentList.innerHTML = "";

    const list = getRecentTransactions();
    if (elements.btnUndoRecent) {
      elements.btnUndoRecent.style.display = list.length > 0 ? "inline-flex" : "none";
    }

    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-empty";
      empty.textContent = isFetchingRecent ? "Loading recent transactions from Sheet..." : "No recent transactions found.";
      elements.recentList.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    list.forEach((item) => fragment.appendChild(createTransactionRow(item)));
    elements.recentList.appendChild(fragment);
  }

  async function undoTransaction(item) {
    haptic(15);
    localMutationEpoch++;

    removeRecentTransaction(item.id);
    renderRecentList();
    removeFromAllTransactions(item);

    const queue = getOfflineQueue();
    const matchingUnsent = queue.some((q) => !inFlightQueueIds.has(q.id) && isSameTransaction(q, item));
    const filteredQueue = queue.filter((q) => inFlightQueueIds.has(q.id) || !isSameTransaction(q, item));
    const wasRemovedBeforeSend = matchingUnsent && filteredQueue.length !== queue.length;

    const undoPayload = {
      row: item.row,
      date: item.date,
      description: item.description,
      category: item.category,
      from: item.from,
      to: item.to,
      amount: item.amount
    };

    if (wasRemovedBeforeSend) {
      saveOfflineQueue(filteredQueue);
      updateQueueUI();
    } else if (navigator.onLine && state.scriptUrl) {
      const undoClientId = generateId("undo");
      try {
        const data = await dispatchScriptWrite({ action: "undo", clientId: undoClientId, sheetName: item.sheetName || null, ...undoPayload }, [undoClientId]);
        if (Array.isArray(data?.recentTransactions)) {
          applyServerSyncResponse(data);
        } else {
          schedulePostWriteRefresh({ includeAllTx: true, includeBalances: true });
        }
      } catch (e) {
        console.warn("Could not dispatch undo to sheet, queueing offline:", e);
        enqueueItem("undo", undoPayload);
      }
    } else {
      enqueueItem("undo", undoPayload);
    }

    closeRecentModal();
    showToast(!wasRemovedBeforeSend && !navigator.onLine ? "Transaction undone. Offline undo queued to sync." : "Transaction undone.", !wasRemovedBeforeSend && !navigator.onLine ? "info" : "success");
  }

  // =========================================================================
  // Goop Droplet Animation & Transaction Submission
  // =========================================================================

  function triggerGoopBurst(sourceElement, event) {
    if (!sourceElement) return;
    const rect = sourceElement.getBoundingClientRect();
    const originX = (event?.clientX && event?.clientY) ? event.clientX : rect.left + rect.width / 2;
    const originY = (event?.clientX && event?.clientY) ? event.clientY : rect.top + rect.height / 2;

    const container = document.createElement("div");
    container.className = "goop-burst-container";

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < LIMITS.DROPLET_COUNT; i++) {
      const droplet = document.createElement("div");
      droplet.className = "goop-droplet";
      const size = Math.random() < 0.25 ? Math.floor(Math.random() * 3) + 9 : Math.floor(Math.random() * 5) + 4;
      const angle = Math.random() * 2 * Math.PI;
      const distance = Math.floor(Math.random() * 55) + 40;
      const vx = Math.cos(angle) * distance;
      const vy = Math.sin(angle) * distance * 0.8 - (Math.random() * 25 + 18);
      const gravity = Math.floor(Math.random() * 35) + 55;
      const duration = Math.floor(Math.random() * 100) + 440;

      Object.assign(droplet.style, {
        width: `${size}px`,
        height: `${size}px`,
        left: `${originX}px`,
        top: `${originY}px`
      });
      droplet.style.setProperty("--vx", `${vx}px`);
      droplet.style.setProperty("--vy", `${vy}px`);
      droplet.style.setProperty("--g", `${gravity}px`);
      droplet.style.setProperty("--duration", `${duration}ms`);
      fragment.appendChild(droplet);
    }

    container.appendChild(fragment);
    document.body.appendChild(container);
    setTimeout(() => container.remove(), 700);
  }

  function resetTransactionForm() {
    currentCents = 0;
    if (elements.amountInput) elements.amountInput.value = "";
    if (elements.descInput) elements.descInput.value = "";
    resetWheelToBlank();
    state.selectedCategory = state.defaults.category || "";
    state.selectedFrom = state.defaults.from || "";
    state.selectedTo = state.defaults.to || "";
    state.roundUp.userToggled = null;
    updateAllButtons();
    setDate(getFormattedDate(new Date()));
    blurActiveElement();
  }

  let submitBurstTimer = null;

  async function submitTransaction(e) {
    const amount = currentCents / 100;
    if (currentCents <= 0 || isNaN(amount)) {
      const card = elements.amountCard || elements.amountInput?.closest(".amount-card");
      showValidationError(card, elements.amountInput);
      return;
    }

    const desc = activeQuickFill ? activeQuickFill.title : (elements.descInput?.value.trim() || "");
    if (!desc) {
      showValidationError(elements.descInput, elements.descInput);
      return;
    }

    const requiredFields = [
      { key: "selectedCategory", field: "category", el: elements.btnSelectCategory },
      { key: "selectedFrom", field: "from", el: elements.btnSelectFrom },
      { key: "selectedTo", field: "to", el: elements.btnSelectTo }
    ];
    for (const req of requiredFields) {
      if (!state[req.key]) {
        haptic([20, 30, 20]);
        highlightError(req.el);
        openPicker(req.field);
        return;
      }
    }

    const fromLower = state.selectedFrom.trim().toLowerCase();
    const toLower = state.selectedTo.trim().toLowerCase();
    if (fromLower === toLower || (fromLower === "income" && toLower === "spending")) {
      haptic([20, 30, 20]);
      highlightError(elements.btnSelectFrom);
      highlightError(elements.btnSelectTo);
      return;
    }

    if (!state.scriptUrl) {
      haptic(25);
      showToast("Please connect your Google Sheet in Settings first.", "error");
      openSettings();
      return;
    }

    localMutationEpoch++;

    const payload = {
      date: state.selectedDate,
      description: desc,
      category: state.selectedCategory,
      from: state.selectedFrom,
      to: state.selectedTo,
      amount
    };

    const spareCents = (100 - (currentCents % 100)) % 100;
    const roundUpPayload = (state.roundUp.unlocked && isRoundUpActive() && spareCents > 0)
      ? {
          date: state.selectedDate,
          description: `${desc} - Round Up`,
          category: "Transfer",
          from: state.roundUp.from || "Checking",
          to: state.roundUp.to || "Savings",
          amount: Number((spareCents / 100).toFixed(2))
        }
      : null;

    enqueueItem("add", payload);
    addRecentTransaction(payload);
    if (roundUpPayload) {
      enqueueItem("add", roundUpPayload);
      addRecentTransaction(roundUpPayload);
    }

    haptic(15);

    if (state.animationsEnabled) {
      triggerGoopBurst(elements.btnSubmit, e);
      clearTimeout(submitBurstTimer);
      elements.btnSubmit?.classList.add("bursting");
      if (elements.btnSubmitText) elements.btnSubmitText.textContent = "Adding Transaction...";
      submitBurstTimer = setTimeout(() => {
        elements.btnSubmit?.classList.remove("bursting");
        if (elements.btnSubmitText) elements.btnSubmitText.textContent = "Add Transaction";
      }, TIMINGS.BURST_BTN_MS);
    }

    const formattedAmount = formatCurrency(amount);
    if (roundUpPayload) {
      const formattedRoundUp = formatCurrency(roundUpPayload.amount);
      showToast(
        navigator.onLine
          ? `Added ${formattedAmount} (+ ${formattedRoundUp} to ${state.roundUp.to || "Savings"})!`
          : `Saved offline (${formattedAmount} + ${formattedRoundUp} round up).`,
        "success"
      );
    } else {
      showToast(
        navigator.onLine
          ? `Added ${formattedAmount} to ${state.sheetName || "Transactions"}!`
          : `Saved offline (${formattedAmount}). Will sync when online.`,
        "success"
      );
    }

    resetTransactionForm();
    if (navigator.onLine) processOfflineQueue(false);
  }

  // =========================================================================
  // Theme & Settings Modal Controllers
  // =========================================================================

  function updateThemeUI() {
    const themeId = state.accentTheme || "emerald";
    if (elements.themePalette) {
      elements.themePalette.querySelectorAll(".theme-swatch").forEach((s) => {
        s.classList.toggle("active", s.dataset.themeId === themeId);
      });
    }
    if (elements.themeNameBadge) {
      const activeSwatch = elements.themePalette?.querySelector(`.theme-swatch[data-theme-id="${themeId}"]`);
      elements.themeNameBadge.textContent = activeSwatch?.dataset.themeName || "Emerald";
    }
  }

  function applyTheme(themeId) {
    state.accentTheme = themeId;
    writeStorage(STORAGE_KEYS.accentTheme, themeId);
    document.documentElement.setAttribute("data-theme", themeId);
    updateThemeUI();
  }

  function initTheme() {
    document.documentElement.setAttribute("data-theme", state.accentTheme || "emerald");
    updateThemeUI();
    elements.themePalette?.addEventListener("click", (e) => {
      const swatch = e.target.closest(".theme-swatch");
      if (!swatch) return;
      const themeId = swatch.dataset.themeId;
      if (themeId) {
        haptic(10);
        applyTheme(themeId);
      }
    });
  }

  function openSettings() {
    if (elements.scriptUrlInput) elements.scriptUrlInput.value = state.scriptUrl;
    if (elements.hapticsToggle) elements.hapticsToggle.checked = state.hapticsEnabled;
    if (elements.animationsToggle) elements.animationsToggle.checked = state.animationsEnabled;
    updateDefaultButtons();
    updateRoundUpSettingsUI();
    updateQueueUI();
    updateThemeUI();
    setModalOpen(elements.settingsModal, true);
  }

  function closeSettings() {
    setModalOpen(elements.settingsModal, false);
  }

  function saveSettings() {
    const url = elements.scriptUrlInput ? elements.scriptUrlInput.value.trim() : "";
    state.scriptUrl = url;
    writeStorage(STORAGE_KEYS.scriptUrl, url);
    closeSettings();
    showToast("Settings saved!", "success");
    syncOptions(true);
  }

  // =========================================================================
  // App Force Update
  // =========================================================================

  async function forceAppUpdate() {
    haptic(15);
    if (!navigator.onLine) {
      showToast("Offline: running latest saved version.", "info");
      return;
    }
    showToast("Checking for updates...", "info");
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }
      if ("serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((reg) => reg.unregister()));
      }
    } catch (err) {
      console.warn("Force update cache purge warning:", err);
    }

    const baseUrl = window.location.pathname || "./";
    window.location.replace(`${baseUrl}?v=${Date.now()}`);
  }

  // =========================================================================
  // Quick Fill Wheel Controller (Cached Options & 3D Cylinder Physics)
  // =========================================================================

  let quickFillCache = null;

  function getQuickFillOptions() {
    if (quickFillCache === null) {
      quickFillCache = readJsonStorage(STORAGE_KEYS.quickFill, []);
    }
    return quickFillCache;
  }

  function saveQuickFillOptions(opts) {
    quickFillCache = Array.isArray(opts) ? opts : [];
    writeJsonStorage(STORAGE_KEYS.quickFill, quickFillCache);
    updateWheelVisibility();
  }

  let activeQuickFill = null;
  let currentWheelIndex = 0;
  let currentVirtualIndex = 0;
  let isDraggingWheel = false;
  let wheelAnimFrame = null;

  function updateWheelVisibility() {
    if (!elements.descSplitContainer) return;
    const hasOptions = getQuickFillOptions().length > 0;
    elements.descSplitContainer.classList.toggle("no-wheel", !hasOptions);
    if (hasOptions) renderWheelSlots(currentWheelIndex);
  }

  function renderWheelSlots(virtualIndex = currentVirtualIndex) {
    const cylinder = elements.wheelCylinder;
    if (!cylinder) return;
    const options = getQuickFillOptions();
    cylinder.innerHTML = "";
    if (options.length === 0) return;

    const totalSlots = options.length + 1;
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < totalSlots; i++) {
      const diff = i - virtualIndex;
      if (Math.abs(diff) > 2.8) continue;

      const slot = document.createElement("div");
      slot.className = "wheel-slot";
      slot.textContent = i === 0 ? "" : options[i - 1].title;

      const angle = diff * -20;
      const translateY = diff * 18;
      const translateZ = Math.max(0, 24 - Math.abs(diff) * 10);
      const scale = Math.max(0.76, 1 - Math.abs(diff) * 0.10);
      const opacity = Math.max(0, 1 - Math.abs(diff) * 0.40);

      slot.style.transform = `rotateX(${angle}deg) translateY(${translateY}px) translateZ(${translateZ}px) scale(${scale})`;
      slot.style.opacity = String(opacity);

      if (Math.abs(diff) < 0.35) {
        slot.classList.add("center");
        if (i > 0) slot.classList.add("active-option");
      } else {
        slot.classList.add(diff < 0 ? "above" : "below");
      }
      fragment.appendChild(slot);
    }
    cylinder.appendChild(fragment);
  }

  function onWheelSnapped(index) {
    const options = getQuickFillOptions();
    if (index > 0 && index <= options.length) {
      const selected = options[index - 1];
      activeQuickFill = selected;

      if (selected.amount && typeof selected.amount === "number" && selected.amount > 0) {
        currentCents = Math.round(selected.amount * 100);
        if (elements.amountInput) elements.amountInput.value = formatCentsWithCommas(currentCents);
      }

      if (selected.category) state.selectedCategory = selected.category;
      if (selected.from) state.selectedFrom = selected.from;
      if (selected.to) state.selectedTo = selected.to;
      state.roundUp.userToggled = null;
      updateAllButtons();

      elements.descSplitContainer?.classList.remove("wheel-scrolling");
      elements.descSplitContainer?.classList.add("wheel-expanded");
      haptic(15);
    } else {
      activeQuickFill = null;
      elements.descSplitContainer?.classList.remove("wheel-expanded", "wheel-scrolling");
    }
  }

  function snapWheelToIndex(targetIndex, duration = 200) {
    if (wheelAnimFrame) cancelAnimationFrame(wheelAnimFrame);
    const startVal = currentVirtualIndex;
    const startTime = performance.now();

    function animate(now) {
      const progress = Math.min(1, (now - startTime) / duration);
      const ease = 1 - Math.pow(1 - progress, 3);
      currentVirtualIndex = startVal + (targetIndex - startVal) * ease;
      renderWheelSlots(currentVirtualIndex);

      if (progress < 1) {
        wheelAnimFrame = requestAnimationFrame(animate);
      } else {
        wheelAnimFrame = null;
        currentVirtualIndex = targetIndex;
        currentWheelIndex = targetIndex;
        renderWheelSlots(currentWheelIndex);
        onWheelSnapped(targetIndex);
      }
    }
    wheelAnimFrame = requestAnimationFrame(animate);
  }

  function resetWheelToBlank() {
    if (wheelAnimFrame) {
      cancelAnimationFrame(wheelAnimFrame);
      wheelAnimFrame = null;
    }
    currentWheelIndex = 0;
    currentVirtualIndex = 0;
    activeQuickFill = null;
    elements.descSplitContainer?.classList.remove("wheel-expanded", "wheel-scrolling", "desc-expanded");
    renderWheelSlots(0);
  }

  function initWheelEvents() {
    const wrapper = elements.quickWheelWrapper;
    if (!wrapper) return;

    let startY = 0;
    let dragStartVirtual = 0;
    let lastHapticIndex = 0;
    let recentMoves = [];
    let hasExceededThreshold = false;

    wrapper.addEventListener("touchmove", (e) => {
      if (isDraggingWheel) e.preventDefault();
    }, { passive: false });

    wrapper.addEventListener("touchstart", (e) => {
      if (e.target.closest("#btnWheelReset") || getQuickFillOptions().length === 0) return;
      e.stopPropagation();
      blurActiveElement();
    }, { passive: true });

    wrapper.addEventListener("pointerdown", (e) => {
      if (e.target.closest("#btnWheelReset") || getQuickFillOptions().length === 0) return;
      blurActiveElement();

      isDraggingWheel = true;
      hasExceededThreshold = false;
      startY = e.clientY;
      dragStartVirtual = currentVirtualIndex;
      lastHapticIndex = Math.round(currentVirtualIndex);
      recentMoves = [{ y: e.clientY, time: performance.now() }];

      try { wrapper.setPointerCapture(e.pointerId); } catch (_) {}
      if (wheelAnimFrame) cancelAnimationFrame(wheelAnimFrame);
      e.preventDefault();
    });

    wrapper.addEventListener("pointermove", (e) => {
      if (!isDraggingWheel) return;

      const now = performance.now();
      recentMoves.push({ y: e.clientY, time: now });
      while (recentMoves.length > 1 && now - recentMoves[0].time > 90) recentMoves.shift();

      const maxIdx = getQuickFillOptions().length;
      const deltaY = e.clientY - startY;

      if (!hasExceededThreshold && Math.abs(deltaY) > 4) {
        hasExceededThreshold = true;
        elements.descSplitContainer?.classList.add("wheel-scrolling");
        blurActiveElement();
      }

      let newVirtual = dragStartVirtual + (-deltaY / 64);
      if (newVirtual < 0) newVirtual *= 0.22;
      else if (newVirtual > maxIdx) newVirtual = maxIdx + (newVirtual - maxIdx) * 0.22;

      const candidateIndex = Math.round(newVirtual);
      if (candidateIndex !== lastHapticIndex && candidateIndex >= 0 && candidateIndex <= maxIdx) {
        haptic(10);
        lastHapticIndex = candidateIndex;
      }

      currentVirtualIndex = newVirtual;
      renderWheelSlots(currentVirtualIndex);
      e.preventDefault();
    });

    wrapper.addEventListener("pointerup", () => {
      if (!isDraggingWheel) return;
      isDraggingWheel = false;

      const maxIdx = getQuickFillOptions().length;
      const now = performance.now();
      const validMoves = recentMoves.filter((m) => now - m.time <= 80);
      let velocityY = 0;

      if (validMoves.length >= 2) {
        const dt = validMoves[validMoves.length - 1].time - validMoves[0].time;
        if (dt > 15) velocityY = (validMoves[validMoves.length - 1].y - validMoves[0].y) / dt;
      }

      let slotImpulse = 0;
      if (Math.abs(velocityY) > 0.45) {
        slotImpulse = (velocityY < 0 ? 1 : -1) * (Math.abs(velocityY) > 1.2 ? 2 : 1);
      }
      const target = Math.max(0, Math.min(maxIdx, Math.round(currentVirtualIndex + slotImpulse)));
      snapWheelToIndex(target, 240);
    });

    wrapper.addEventListener("pointercancel", () => {
      if (!isDraggingWheel) return;
      isDraggingWheel = false;
      const maxIdx = getQuickFillOptions().length;
      snapWheelToIndex(Math.max(0, Math.min(maxIdx, Math.round(currentVirtualIndex))), 200);
    });

    wrapper.addEventListener("wheel", (e) => {
      e.preventDefault();
      const maxIdx = getQuickFillOptions().length;
      if (maxIdx === 0) return;
      const target = Math.max(0, Math.min(maxIdx, currentWheelIndex + (e.deltaY > 0 ? 1 : -1)));
      if (target !== currentWheelIndex) {
        haptic(10);
        snapWheelToIndex(target, 180);
      }
    }, { passive: false });
  }

  // =========================================================================
  // Quick Fill Settings Manager & Reorderable List
  // =========================================================================

  function openQuickFillSettings() {
    renderQuickFillSettingsList();
    setModalOpen(elements.quickFillSettingsModal, true);
  }

  function closeQuickFillSettings() {
    setModalOpen(elements.quickFillSettingsModal, false);
  }

  function renderQuickFillSettingsList() {
    const list = elements.qfSortableList;
    if (!list) return;
    list.innerHTML = "";
    const options = getQuickFillOptions();

    if (elements.qfEmptyHint) elements.qfEmptyHint.style.display = options.length === 0 ? "block" : "none";
    if (options.length === 0) return;

    const fragment = document.createDocumentFragment();
    options.forEach((opt, index) => {
      const itemEl = document.createElement("div");
      itemEl.className = "qf-item";
      itemEl.dataset.id = opt.id;
      itemEl.dataset.index = index;

      const handle = document.createElement("div");
      handle.className = "qf-drag-handle";
      handle.innerHTML = "&#9776;";
      handle.title = "Drag to reorder";

      const info = document.createElement("div");
      info.className = "qf-item-info";

      const title = document.createElement("div");
      title.className = "qf-item-title";
      title.textContent = opt.title;

      const badges = document.createElement("div");
      badges.className = "qf-item-badges";
      const amtBadge = opt.amount && opt.amount > 0 ? `${formatCurrency(opt.amount)} • ` : "";
      badges.textContent = `${amtBadge}${opt.category || "No Category"} • ${opt.from || "Any"} → ${opt.to || "Any"}`;
      info.append(title, badges);

      const actions = document.createElement("div");
      actions.className = "qf-item-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "qf-action-btn";
      editBtn.title = "Edit option";
      editBtn.setAttribute("aria-label", "Edit option");
      editBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;
      editBtn.addEventListener("click", () => openQuickFillEditor(opt));

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "qf-action-btn delete";
      deleteBtn.title = "Delete option";
      deleteBtn.setAttribute("aria-label", "Delete option");
      deleteBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
      deleteBtn.addEventListener("click", () => {
        haptic(15);
        saveQuickFillOptions(getQuickFillOptions().filter((o) => o.id !== opt.id));
        renderQuickFillSettingsList();
        showToast(`Option "${opt.title}" removed.`, "info");
      });

      actions.append(editBtn, deleteBtn);
      itemEl.append(handle, info, actions);
      fragment.appendChild(itemEl);
    });

    list.appendChild(fragment);
    initSortableDrag(list);
  }

  function initSortableDrag(container) {
    const handles = container.querySelectorAll(".qf-drag-handle");
    handles.forEach((handle) => {
      handle.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
      handle.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();

        const itemEl = handle.closest(".qf-item");
        if (!itemEl) return;
        const allItems = [...container.querySelectorAll(".qf-item")];
        const startIndex = allItems.indexOf(itemEl);
        if (startIndex === -1 || allItems.length < 2) return;

        haptic(15);
        const initialRects = allItems.map((el) => el.getBoundingClientRect());
        const itemStep = initialRects[startIndex].height + 10;
        const startClientY = e.clientY;
        let currentTargetIndex = startIndex;

        itemEl.classList.add("dragging");
        Object.assign(itemEl.style, { zIndex: "1000", position: "relative", transition: "box-shadow 0.2s ease, opacity 0.2s ease" });
        allItems.forEach((el, idx) => {
          if (idx !== startIndex) el.style.transition = "transform 0.2s cubic-bezier(0.2, 0, 0, 1)";
        });

        try { handle.setPointerCapture(e.pointerId); } catch (_) {}

        const onPointerMove = (moveEvt) => {
          moveEvt.preventDefault();
          const deltaY = moveEvt.clientY - startClientY;
          itemEl.style.transform = `translateY(${deltaY}px) scale(1.02)`;

          const draggedMidY = initialRects[startIndex].top + initialRects[startIndex].height / 2 + deltaY;
          let newTarget = startIndex;
          for (let i = 0; i < allItems.length; i++) {
            if (i === startIndex) continue;
            const mid = initialRects[i].top + initialRects[i].height / 2;
            if (i < startIndex && draggedMidY < mid) newTarget = Math.min(newTarget, i);
            else if (i > startIndex && draggedMidY > mid) newTarget = Math.max(newTarget, i);
          }

          if (newTarget !== currentTargetIndex) {
            haptic(10);
            currentTargetIndex = newTarget;
            allItems.forEach((el, i) => {
              if (i === startIndex) return;
              const shiftDown = startIndex > currentTargetIndex && i >= currentTargetIndex && i < startIndex;
              const shiftUp = startIndex < currentTargetIndex && i > startIndex && i <= currentTargetIndex;
              el.style.transform = shiftUp ? `translateY(-${itemStep}px)` : shiftDown ? `translateY(${itemStep}px)` : "translateY(0px)";
            });
          }
        };

        const onPointerEnd = (endEvt) => {
          try { handle.releasePointerCapture(endEvt.pointerId); } catch (_) {}
          window.removeEventListener("pointermove", onPointerMove);
          window.removeEventListener("pointerup", onPointerEnd);
          window.removeEventListener("pointercancel", onPointerEnd);

          allItems.forEach((el) => Object.assign(el.style, { transform: "", transition: "", zIndex: "", position: "" }));
          itemEl.classList.remove("dragging");

          if (currentTargetIndex !== startIndex) {
            const options = [...getQuickFillOptions()];
            const [moved] = options.splice(startIndex, 1);
            options.splice(currentTargetIndex, 0, moved);
            saveQuickFillOptions(options);
            haptic(15);
            renderQuickFillSettingsList();
          }
        };

        window.addEventListener("pointermove", onPointerMove, { passive: false });
        window.addEventListener("pointerup", onPointerEnd);
        window.addEventListener("pointercancel", onPointerEnd);
      });
    });
  }

  // =========================================================================
  // Unified Editor Dialog (Presets & Transactions)
  // =========================================================================

  let editorMode = "preset";
  let editorTxOriginal = null;
  let editorTxDate = "";
  let qfEditorCents = 0;
  let qfEditorState = { id: null, title: "", amount: null, category: "", from: "", to: "" };

  function populateEditorModal({ mode, titleText, saveText, showDelete, categoryHeader, amtVal, txDate, skipChecked }) {
    editorMode = mode;
    if (elements.qfDateField) elements.qfDateField.style.display = mode === "transaction" ? "block" : "none";
    if (elements.qfSkipRow) elements.qfSkipRow.style.display = mode === "transaction" ? "flex" : "none";
    if (elements.qfCategoryHeaderLabel) elements.qfCategoryHeaderLabel.textContent = categoryHeader;
    if (elements.qfEditorTitle) elements.qfEditorTitle.textContent = titleText;
    if (elements.btnSaveQuickFillOption) elements.btnSaveQuickFillOption.textContent = saveText;
    if (elements.btnDeleteQuickFillOption) elements.btnDeleteQuickFillOption.style.display = showDelete ? "block" : "none";

    if (mode === "transaction") {
      if (elements.qfDateText) elements.qfDateText.textContent = formatHumanDate(txDate);
      if (elements.qfDatePicker) elements.qfDatePicker.value = txDate;
      if (elements.qfSkipToggle) elements.qfSkipToggle.checked = Boolean(skipChecked);
    }

    if (elements.qfTitleInput) elements.qfTitleInput.value = qfEditorState.title;
    qfEditorCents = amtVal > 0 ? Math.round(amtVal * 100) : 0;
    if (elements.qfAmountInput) elements.qfAmountInput.value = qfEditorCents > 0 ? formatCentsWithCommas(qfEditorCents) : "";

    if (elements.qfCatBtnText) elements.qfCatBtnText.textContent = qfEditorState.category || "(None)";
    if (elements.qfFromBtnText) elements.qfFromBtnText.textContent = qfEditorState.from || "(None)";
    if (elements.qfToBtnText) elements.qfToBtnText.textContent = qfEditorState.to || "(None)";

    setModalOpen(elements.transactionEditorModal, true);
  }

  function openQuickFillEditor(opt = null) {
    editorTxOriginal = null;
    editorTxDate = "";
    qfEditorState = opt ? { ...opt } : { id: null, title: "", amount: null, category: "", from: "", to: "" };
    populateEditorModal({
      mode: "preset",
      titleText: opt ? "Edit Quick Fill Option" : "Add Quick Fill Option",
      saveText: "Save Option",
      showDelete: Boolean(opt),
      categoryHeader: "Autofill Values",
      amtVal: qfEditorState.amount || 0
    });
  }

  function openTransactionEditor(tx) {
    if (!tx) return;
    editorTxOriginal = tx;
    editorTxDate = tx.date || getFormattedDate(new Date());
    const desc = (tx.description && tx.description !== "Untitled") ? tx.description : "";
    const rawAmt = parseFloat(tx.amount || 0);
    qfEditorState = {
      id: tx.id || null,
      title: desc,
      amount: rawAmt > 0 ? rawAmt : null,
      category: tx.category || "",
      from: tx.from || "",
      to: tx.to || ""
    };
    populateEditorModal({
      mode: "transaction",
      titleText: "Edit Transaction",
      saveText: "Save Changes",
      showDelete: true,
      categoryHeader: "Category & Accounts",
      amtVal: rawAmt,
      txDate: editorTxDate,
      skipChecked: tx.skip
    });
    haptic(15);
  }

  function closeQuickFillEditor() {
    setModalOpen(elements.transactionEditorModal, false);
  }

  async function saveEditedTransaction() {
    const title = elements.qfTitleInput ? elements.qfTitleInput.value.trim() : "";
    if (!title) {
      showValidationError(elements.qfTitleInput, elements.qfTitleInput);
      return;
    }

    const amount = qfEditorCents > 0 ? (qfEditorCents / 100) : 0;
    if (amount <= 0) {
      showValidationError(elements.qfAmountInput, elements.qfAmountInput);
      return;
    }

    const orig = editorTxOriginal || {};
    const updatedTx = {
      id: orig.id,
      sheetName: orig.sheetName || null,
      row: orig.row,
      date: editorTxDate || orig.date || getFormattedDate(new Date()),
      description: title,
      amount,
      category: qfEditorState.category || "",
      from: qfEditorState.from || "",
      to: qfEditorState.to || "",
      skip: Boolean(elements.qfSkipToggle?.checked)
    };

    const hasChanges =
      (orig.date || "") !== updatedTx.date ||
      (orig.description || "").trim() !== updatedTx.description ||
      Math.abs((parseFloat(orig.amount) || 0) - updatedTx.amount) >= 0.009 ||
      (orig.category || "") !== updatedTx.category ||
      (orig.from || "") !== updatedTx.from ||
      (orig.to || "") !== updatedTx.to ||
      Boolean(orig.skip) !== updatedTx.skip;

    if (!hasChanges) {
      closeQuickFillEditor();
      return;
    }

    localMutationEpoch++;

    // Optimistically update recent & all transactions caches
    const recentList = getRecentTransactions();
    const rIdx = recentList.findIndex((t) => isSameTransaction(t, orig));
    if (rIdx !== -1) {
      recentList[rIdx] = { ...recentList[rIdx], ...updatedTx };
      saveRecentTransactions(recentList);
      renderRecentList();
    }

    const allList = loadAllTransactionsFromStorage();
    const aIdx = allList.findIndex((t) => isSameTransaction(t, orig));
    if (aIdx !== -1) {
      allList[aIdx] = { ...allList[aIdx], ...updatedTx };
      saveAllTransactionsToStorage(allList);
      applyAllTxFiltersAndRender(false);
    }

    // Update offline queue in place or dispatch edit to Google Sheet
    const queue = getOfflineQueue();
    const qIdx = queue.findIndex((q) => isSameTransaction(q, orig));
    const editPayload = { sheetName: orig.sheetName || null, row: orig.row, original: orig, updated: updatedTx };

    editorTxOriginal = { ...orig, ...updatedTx };
    closeQuickFillEditor();
    haptic(15);
    showToast("Transaction updated!", "success");

    if (qIdx !== -1 && !inFlightQueueIds.has(queue[qIdx].id)) {
      Object.assign(queue[qIdx], {
        date: updatedTx.date,
        description: updatedTx.description,
        amount: updatedTx.amount,
        category: updatedTx.category,
        from: updatedTx.from,
        to: updatedTx.to,
        skip: updatedTx.skip
      });
      saveOfflineQueue(queue);
      updateQueueUI();
    } else if (navigator.onLine && state.scriptUrl) {
      const editClientId = generateId("edit");
      try {
        const data = await dispatchScriptWrite({ action: "edit", clientId: editClientId, ...editPayload }, [editClientId]);
        if (Array.isArray(data?.recentTransactions)) {
          applyServerSyncResponse(data);
        } else {
          schedulePostWriteRefresh({ includeAllTx: true, includeBalances: true });
        }
      } catch (e) {
        console.warn("Could not dispatch edit to sheet, queueing offline:", e);
        enqueueItem("edit", editPayload);
      }
    } else {
      enqueueItem("edit", editPayload);
    }
  }

  function saveQuickFillOption() {
    if (editorMode === "transaction") {
      saveEditedTransaction();
      return;
    }

    const title = elements.qfTitleInput ? elements.qfTitleInput.value.trim() : "";
    if (!title) {
      showValidationError(elements.qfTitleInput, elements.qfTitleInput);
      return;
    }

    const amount = qfEditorCents > 0 ? (qfEditorCents / 100) : null;
    const options = [...getQuickFillOptions()];
    const fields = { title, amount, category: qfEditorState.category, from: qfEditorState.from, to: qfEditorState.to };

    if (qfEditorState.id) {
      const idx = options.findIndex((o) => o.id === qfEditorState.id);
      if (idx !== -1) options[idx] = { ...options[idx], ...fields };
    } else {
      options.push({ id: generateId("qf"), ...fields });
    }

    saveQuickFillOptions(options);
    closeQuickFillEditor();
    renderQuickFillSettingsList();
    haptic(15);
    showToast(`Option "${title}" saved to wheel!`, "success");
  }

  // =========================================================================
  // Preset Export / Import & Conflict Resolution
  // =========================================================================

  function formatPresetCount(count) {
    return `${count} ${count === 1 ? "preset" : "presets"}`;
  }

  async function exportQuickFillPresets() {
    const options = getQuickFillOptions();
    if (!options.length) {
      showToast("No presets to export.", "info");
      return;
    }

    const jsonStr = JSON.stringify(options, null, 2);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(jsonStr);
        haptic(15);
        showToast(`Copied ${formatPresetCount(options.length)} to clipboard!`, "success");
        return;
      }
    } catch (_) {}

    try {
      const t = document.createElement("textarea");
      t.value = jsonStr;
      Object.assign(t.style, { position: "fixed", top: "-9999px", left: "-9999px", opacity: "0", pointerEvents: "none" });
      document.body.appendChild(t);
      t.select();
      document.execCommand("copy");
      t.remove();
      haptic(15);
      showToast(`Copied ${formatPresetCount(options.length)} to clipboard!`, "success");
    } catch (_) {
      showToast("Unable to copy presets to clipboard.", "error");
    }
  }

  let pendingConflicts = [];
  let pendingNonConflicts = [];

  function openImportModal() {
    pendingConflicts = [];
    pendingNonConflicts = [];
    if (elements.importModalTitle) elements.importModalTitle.textContent = "Import Presets";
    if (elements.importPasteView) elements.importPasteView.style.display = "block";
    if (elements.importConflictView) elements.importConflictView.style.display = "none";
    if (elements.importFallbackContainer) elements.importFallbackContainer.style.display = "none";
    if (elements.importFallbackTextarea) elements.importFallbackTextarea.value = "";
    setModalOpen(elements.importPresetsModal, true);
  }

  function closeImportModal() {
    setModalOpen(elements.importPresetsModal, false);
  }

  async function handlePasteClipboardClick() {
    haptic(15);
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text?.trim()) {
          processImportData(text.trim());
          return;
        }
      }
    } catch (err) {
      console.warn("Clipboard read error or denied:", err);
    }

    if (elements.importFallbackContainer) {
      elements.importFallbackContainer.style.display = "block";
      elements.importFallbackTextarea?.focus();
      showToast("Clipboard blocked. Paste text manually below.", "info");
    }
  }

  function handleFallbackImportSubmit() {
    const text = elements.importFallbackTextarea ? elements.importFallbackTextarea.value.trim() : "";
    if (!text) {
      showToast("Please paste preset data first.", "info");
      return;
    }
    processImportData(text);
  }

  function formatPresetDetails(p) {
    const amtStr = p.amount && p.amount > 0 ? formatCurrency(p.amount) : "No amt";
    const catStr = p.category || "No cat";
    const routeStr = (p.from || p.to) ? ` • ${p.from || "Any"} → ${p.to || "Any"}` : "";
    return `${amtStr} • ${catStr}${routeStr}`;
  }

  function processImportData(jsonText) {
    try {
      const parsed = JSON.parse(jsonText);
      if (!Array.isArray(parsed)) throw new Error("Invalid format: expected array.");

      const validPresets = [];
      parsed.forEach((item) => {
        if (!item || typeof item !== "object") return;
        const title = String(item.title || "").trim();
        if (!title) return;
        validPresets.push({
          id: item.id || generateId("qf"),
          title,
          amount: typeof item.amount === "number" && item.amount > 0 ? item.amount : null,
          category: typeof item.category === "string" ? item.category : "",
          from: typeof item.from === "string" ? item.from : "",
          to: typeof item.to === "string" ? item.to : ""
        });
      });

      if (validPresets.length === 0) {
        haptic([20, 30, 20]);
        showToast("No valid presets found.", "error");
        return;
      }

      const existing = getQuickFillOptions();
      const existingMap = new Map(existing.map((p) => [p.title.trim().toLowerCase(), p]));
      const conflicts = [];
      const nonConflicts = [];

      validPresets.forEach((incoming) => {
        const key = incoming.title.trim().toLowerCase();
        if (existingMap.has(key)) {
          conflicts.push({ incoming, existing: existingMap.get(key), choice: "replace" });
        } else {
          nonConflicts.push(incoming);
        }
      });

      if (conflicts.length === 0) {
        saveQuickFillOptions([...existing, ...nonConflicts]);
        renderQuickFillSettingsList();
        closeImportModal();
        haptic(15);
        showToast(`Imported ${formatPresetCount(validPresets.length)} successfully!`, "success");
        return;
      }

      pendingConflicts = conflicts;
      pendingNonConflicts = nonConflicts;
      renderConflictList();

      if (elements.importPasteView) elements.importPasteView.style.display = "none";
      if (elements.importConflictView) elements.importConflictView.style.display = "flex";
      if (elements.importModalTitle) elements.importModalTitle.textContent = "Resolve Conflicts";
      if (elements.conflictSummaryText) {
        elements.conflictSummaryText.textContent = `${formatPresetCount(conflicts.length)} already exist:`;
      }
      haptic(15);
    } catch (err) {
      console.error("Import parse error:", err);
      haptic([20, 30, 20]);
      showToast("Invalid JSON data. Import failed.", "error");
    }
  }

  function renderConflictList() {
    if (!elements.conflictList) return;
    elements.conflictList.innerHTML = "";
    const fragment = document.createDocumentFragment();

    const makeComparisonRow = (tagClass, tagText, preset) => {
      const row = document.createElement("div");
      row.className = "conflict-row";
      const tag = document.createElement("span");
      tag.className = `conflict-tag ${tagClass}`;
      tag.textContent = tagText;
      const detailsText = formatPresetDetails(preset);
      const details = document.createElement("span");
      details.className = "conflict-details";
      details.title = detailsText;
      details.textContent = detailsText;
      row.append(tag, details);
      return row;
    };

    pendingConflicts.forEach((conflict, index) => {
      const card = document.createElement("div");
      card.className = "conflict-item";
      card.dataset.index = index;

      const title = document.createElement("div");
      title.className = "conflict-item-title";
      title.textContent = conflict.incoming.title;

      const comp = document.createElement("div");
      comp.className = "conflict-comparison";
      comp.append(
        makeComparisonRow("existing", "Existing", conflict.existing),
        makeComparisonRow("incoming", "Imported", conflict.incoming)
      );

      const group = document.createElement("div");
      group.className = "conflict-toggle-group";

      const makeChoiceBtn = (choiceVal, label) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `conflict-choice-btn ${conflict.choice === choiceVal ? "active" : ""}`;
        btn.dataset.choice = choiceVal;
        btn.textContent = label;
        return btn;
      };

      const keepBtn = makeChoiceBtn("keep", "Keep Existing");
      const replaceBtn = makeChoiceBtn("replace", "Replace");

      keepBtn.addEventListener("click", () => {
        haptic(10);
        conflict.choice = "keep";
        keepBtn.classList.add("active");
        replaceBtn.classList.remove("active");
      });
      replaceBtn.addEventListener("click", () => {
        haptic(10);
        conflict.choice = "replace";
        replaceBtn.classList.add("active");
        keepBtn.classList.remove("active");
      });

      group.append(keepBtn, replaceBtn);
      card.append(title, comp, group);
      fragment.appendChild(card);
    });

    elements.conflictList.appendChild(fragment);
  }

  function setAllConflictsChoice(choice) {
    haptic(15);
    pendingConflicts.forEach((c) => { c.choice = choice; });
    elements.conflictList?.querySelectorAll(".conflict-item").forEach((card) => {
      const keepBtn = card.querySelector('.conflict-choice-btn[data-choice="keep"]');
      const replaceBtn = card.querySelector('.conflict-choice-btn[data-choice="replace"]');
      keepBtn?.classList.toggle("active", choice === "keep");
      replaceBtn?.classList.toggle("active", choice === "replace");
    });
  }

  function applyConflictResolution() {
    const finalMap = new Map(getQuickFillOptions().map((p) => [p.title.trim().toLowerCase(), p]));

    pendingConflicts.forEach((c) => {
      if (c.choice === "replace") {
        const key = c.incoming.title.trim().toLowerCase();
        finalMap.set(key, { ...c.incoming, id: finalMap.get(key)?.id || c.incoming.id });
      }
    });

    pendingNonConflicts.forEach((p) => {
      const key = p.title.trim().toLowerCase();
      if (!finalMap.has(key)) finalMap.set(key, p);
    });

    const finalPresets = Array.from(finalMap.values());
    saveQuickFillOptions(finalPresets);
    renderQuickFillSettingsList();
    closeImportModal();
    haptic(15);
    showToast(`Import finished! ${formatPresetCount(finalPresets.length)} ready.`, "success");
  }

  // =========================================================================
  // All Transactions Full-Screen Feed & Filters
  // =========================================================================

  let allTransactionsList = [];
  let allTxCacheLoaded = false;
  let filteredTransactionsList = [];
  let allTxRenderOffset = 0;
  let allTxObserver = null;
  let searchDebounceTimer = null;
  let lastRenderedDate = null;
  let lastRenderedRow = null;

  const allTxFilterState = { search: "", startDate: "", endDate: "", minCents: 0, maxCents: 0, category: "", from: "", to: "" };
  const filterDraftState = { startDate: "", endDate: "", minCents: 0, maxCents: 0, category: "", from: "", to: "" };

  function loadAllTransactionsFromStorage(forceReload = false) {
    if (allTxCacheLoaded && !forceReload) return allTransactionsList;
    const parsed = readJsonStorage(STORAGE_KEYS.allTxs, []);
    allTransactionsList = Array.isArray(parsed) ? parsed : [];
    allTxCacheLoaded = true;
    return allTransactionsList;
  }

  function saveAllTransactionsToStorage(txs) {
    allTransactionsList = Array.isArray(txs) ? txs : [];
    allTxCacheLoaded = true;
    writeJsonStorage(STORAGE_KEYS.allTxs, allTransactionsList);
  }

  function addToAllTransactions(tx) {
    const list = loadAllTransactionsFromStorage();
    list.unshift({
      id: tx.id || generateId("tx"),
      sheetName: tx.sheetName || null,
      row: tx.row || null,
      date: tx.date || getFormattedDate(new Date()),
      description: tx.description || "Untitled",
      category: tx.category || "",
      from: tx.from || "",
      to: tx.to || "",
      amount: parseFloat(tx.amount) || 0,
      skip: Boolean(tx.skip),
      timestamp: Date.now()
    });
    saveAllTransactionsToStorage(list);
    if (elements.allTransactionsModal?.classList.contains("open")) applyAllTxFiltersAndRender(false);
  }

  function removeFromAllTransactions(item) {
    const filtered = loadAllTransactionsFromStorage().filter((t) => !isSameTransaction(t, item));
    saveAllTransactionsToStorage(filtered);
    if (elements.allTransactionsModal?.classList.contains("open")) applyAllTxFiltersAndRender(false);
  }

  function reconcileAllTransactionsWithRecent(recentTxs) {
    if (!Array.isArray(recentTxs) || recentTxs.length === 0) return;
    const allList = loadAllTransactionsFromStorage();
    if (!allList.length) return;
    let changed = false;

    recentTxs.forEach((tx) => {
      const idx = allList.findIndex((entry) =>
        (entry.sheetName && tx.sheetName && entry.row && tx.row && entry.sheetName === tx.sheetName && entry.row === tx.row) ||
        (!entry.row && isSameTransaction(entry, tx))
      );
      if (idx !== -1) {
        allList[idx] = tx;
        changed = true;
      }
    });

    if (changed) {
      saveAllTransactionsToStorage(allList);
      if (elements.allTransactionsModal?.classList.contains("open")) applyAllTxFiltersAndRender(false);
    }
  }

  async function fetchAllTransactionsFromSheet(showFeedback = false) {
    if (!state.scriptUrl) {
      if (showFeedback) showToast("Google Script URL not configured", "error");
      return;
    }
    if (!navigator.onLine) {
      if (showFeedback) showToast("Offline: showing cached transactions.", "info");
      return;
    }
    if (isFetchingAllTx) return;

    isFetchingAllTx = true;
    const epochAtStart = localMutationEpoch;
    elements.btnRefreshAllTx?.classList.add("spinning");

    try {
      const res = await fetch(buildScriptUrl("all"));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data?.success && Array.isArray(data.transactions)) {
        if (epochAtStart === localMutationEpoch) {
          saveAllTransactionsToStorage(data.transactions);
          applyAllTxFiltersAndRender(false);
        }
        if (showFeedback) showToast(`Synced ${data.transactions.length} transactions from Sheet`, "success");
      } else if (showFeedback) {
        showToast("No transactions found in Sheet.", "info");
      }
    } catch (err) {
      console.warn("Error fetching all transactions:", err);
      if (showFeedback) showToast("Could not sync with sheet (offline?)", "error");
    } finally {
      isFetchingAllTx = false;
      elements.btnRefreshAllTx?.classList.remove("spinning");
    }
  }

  function isRealFilterVal(val) {
    return Boolean(val && val !== "(All)" && val !== "(None)");
  }

  function createFilterPredicate() {
    const q = (allTxFilterState.search || "").toLowerCase().trim();
    const { startDate, endDate, minCents, maxCents, category, from, to } = allTxFilterState;
    const checkCat = isRealFilterVal(category);
    const checkFrom = isRealFilterVal(from);
    const checkTo = isRealFilterVal(to);

    return (tx) => {
      if (!tx) return false;
      if (q) {
        const haystack = [
          tx.description || "",
          tx.category || "",
          tx.from || "",
          tx.to || "",
          tx.date || "",
          formatHumanDate(tx.date || ""),
          tx.amount ?? ""
        ].join("\0").toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (startDate && tx.date && tx.date < startDate) return false;
      if (endDate && tx.date && tx.date > endDate) return false;
      if (minCents > 0 || maxCents > 0) {
        const txCents = Math.round((parseFloat(tx.amount) || 0) * 100);
        if (minCents > 0 && txCents < minCents) return false;
        if (maxCents > 0 && txCents > maxCents) return false;
      }
      if (checkCat && tx.category !== category) return false;
      if (checkFrom && tx.from !== from) return false;
      if (checkTo && tx.to !== to) return false;
      return true;
    };
  }

  function formatDateSeparator(dateStr) {
    if (!dateStr) return "Unknown Date";
    const todayStr = getFormattedDate(new Date());
    const yestStr = getYesterdayDateStr();
    const pretty = formatHumanDate(dateStr);
    if (dateStr === todayStr) return `Today · ${pretty}`;
    if (dateStr === yestStr) return `Yesterday · ${pretty}`;
    return pretty;
  }

  function updateFilterButtonActiveState() {
    const hasFilter = Boolean(
      allTxFilterState.startDate ||
      allTxFilterState.endDate ||
      allTxFilterState.minCents > 0 ||
      allTxFilterState.maxCents > 0 ||
      isRealFilterVal(allTxFilterState.category) ||
      isRealFilterVal(allTxFilterState.from) ||
      isRealFilterVal(allTxFilterState.to)
    );
    elements.btnOpenAllTxFilter?.classList.toggle("has-filter", hasFilter);
  }

  function applyAllTxFiltersAndRender(resetScroll = true) {
    if (!elements.allTransactionsContainer) return;
    filteredTransactionsList = allTransactionsList.filter(createFilterPredicate());

    if (elements.allTxCountBadge) elements.allTxCountBadge.textContent = filteredTransactionsList.length;
    updateFilterButtonActiveState();

    allTxRenderOffset = 0;
    lastRenderedDate = null;
    lastRenderedRow = null;
    elements.allTransactionsContainer.innerHTML = "";

    if (filteredTransactionsList.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-empty";
      empty.style.padding = "40px 16px";
      empty.textContent = allTransactionsList.length === 0
        ? "No transactions found."
        : "No transactions match your search/filters.";
      elements.allTransactionsContainer.appendChild(empty);
      if (elements.allTxSentinel) elements.allTransactionsContainer.appendChild(elements.allTxSentinel);
      return;
    }

    appendNextAllTxChunk();
    if (resetScroll) elements.allTransactionsContainer.scrollTop = 0;
  }

  function appendNextAllTxChunk() {
    if (!elements.allTransactionsContainer || allTxRenderOffset >= filteredTransactionsList.length) return;

    const chunk = filteredTransactionsList.slice(allTxRenderOffset, allTxRenderOffset + LIMITS.ALL_TX_CHUNK);
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < chunk.length; i++) {
      try {
        const item = chunk[i];
        const itemDate = item.date || "";
        if (itemDate !== lastRenderedDate) {
          lastRenderedDate = itemDate;
          lastRenderedRow?.classList.add("no-separator");

          const sep = document.createElement("div");
          sep.className = "all-tx-date-separator";

          const lineLeft = document.createElement("div");
          lineLeft.className = "all-tx-date-line left";
          const textSpan = document.createElement("span");
          textSpan.className = "all-tx-date-text";
          textSpan.textContent = formatDateSeparator(itemDate);
          const lineRight = document.createElement("div");
          lineRight.className = "all-tx-date-line right";

          sep.append(lineLeft, textSpan, lineRight);
          fragment.appendChild(sep);
        }

        const row = createTransactionRow(item, false);
        lastRenderedRow = row;
        fragment.appendChild(row);
      } catch (rowErr) {
        console.error("Error rendering transaction row:", rowErr);
      }
    }

    elements.allTransactionsContainer.appendChild(fragment);
    allTxRenderOffset += chunk.length;
    if (elements.allTxSentinel) elements.allTransactionsContainer.appendChild(elements.allTxSentinel);
    if (allTxRenderOffset >= filteredTransactionsList.length && lastRenderedRow) {
      lastRenderedRow.classList.add("no-separator");
    }
  }

  function setupAllTxObserver() {
    if (allTxObserver) {
      try { allTxObserver.disconnect(); } catch (_) {}
      allTxObserver = null;
    }
    if (!elements.allTxSentinel) return;

    try {
      allTxObserver = new IntersectionObserver((entries) => {
        if (entries[0]?.isIntersecting) appendNextAllTxChunk();
      }, { root: elements.allTransactionsContainer || null, rootMargin: "300px" });
      allTxObserver.observe(elements.allTxSentinel);
    } catch (e) {
      console.warn("IntersectionObserver init error:", e);
    }
  }

  function syncDraftWithActiveFilter() {
    Object.assign(filterDraftState, {
      startDate: allTxFilterState.startDate,
      endDate: allTxFilterState.endDate,
      minCents: allTxFilterState.minCents,
      maxCents: allTxFilterState.maxCents,
      category: allTxFilterState.category,
      from: allTxFilterState.from,
      to: allTxFilterState.to
    });
  }

  function setPillText(textEl, value, emptyLabel) {
    if (!textEl) return;
    const isEmpty = !value || value === "(None)";
    textEl.textContent = isEmpty ? emptyLabel : value;
    textEl.classList.toggle("placeholder", isEmpty);
  }

  function updateFilterModalUI() {
    setPillText(elements.filterStartDateText, filterDraftState.startDate ? formatHumanDate(filterDraftState.startDate) : "", "Start Date");
    if (elements.filterStartDatePicker) elements.filterStartDatePicker.value = filterDraftState.startDate || "";

    setPillText(elements.filterEndDateText, filterDraftState.endDate ? formatHumanDate(filterDraftState.endDate) : "", "End Date");
    if (elements.filterEndDatePicker) elements.filterEndDatePicker.value = filterDraftState.endDate || "";

    if (elements.filterMinAmount) elements.filterMinAmount.value = filterDraftState.minCents > 0 ? formatCentsWithCommas(filterDraftState.minCents) : "";
    if (elements.filterMaxAmount) elements.filterMaxAmount.value = filterDraftState.maxCents > 0 ? formatCentsWithCommas(filterDraftState.maxCents) : "";

    setPillText(elements.filterCatText, filterDraftState.category, "(None)");
    setPillText(elements.filterFromText, filterDraftState.from, "(None)");
    setPillText(elements.filterToText, filterDraftState.to, "(None)");
  }

  function resetAllTxFilters() {
    Object.assign(allTxFilterState, { startDate: "", endDate: "", minCents: 0, maxCents: 0, category: "", from: "", to: "" });
    syncDraftWithActiveFilter();
    updateFilterModalUI();
    applyAllTxFiltersAndRender(true);
    haptic(15);
  }

  function openAllTxFilterModal() {
    syncDraftWithActiveFilter();
    updateFilterModalUI();
    setModalOpen(elements.allTxFilterModal, true);
  }

  function closeAllTxFilterModal() {
    setModalOpen(elements.allTxFilterModal, false);
  }

  function applyFilterModal() {
    Object.assign(allTxFilterState, filterDraftState);
    closeAllTxFilterModal();
    applyAllTxFiltersAndRender(true);
    haptic(15);
  }

  function openAllTransactionsPage() {
    haptic(15);
    setModalOpen(elements.allTransactionsModal, true);
    try {
      loadAllTransactionsFromStorage(true);
      setupAllTxObserver();
      applyAllTxFiltersAndRender(true);
    } catch (err) {
      console.error("Error opening all transactions page:", err);
    }
    fetchAllTransactionsFromSheet(false);
  }

  function closeAllTransactionsPage() {
    if (allTxObserver) {
      try { allTxObserver.disconnect(); } catch (_) {}
      allTxObserver = null;
    }
    setModalOpen(elements.allTransactionsModal, false);
  }

  // =========================================================================
  // Event Listener Bindings & Initialization
  // =========================================================================

  function bindEventListeners() {
    // Main Date Pills
    elements.btnDateToday?.addEventListener("click", () => setDate(getFormattedDate(new Date())));
    elements.btnDateYesterday?.addEventListener("click", () => setDate(getYesterdayDateStr()));
    elements.btnDateCustom?.addEventListener("click", () => openNativeDatePicker(elements.datePicker));
    elements.datePicker?.addEventListener("change", (e) => {
      if (e.target.value) setDate(e.target.value);
    });

    // Main ATM Amount & Description Inputs
    bindAtmAmountInput(elements.amountInput, (cents) => {
      currentCents = cents;
      updateRoundUpUI();
    });
    elements.amountInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        elements.descInput?.focus();
      }
    });
    elements.descInput?.addEventListener("input", () => {
      if (elements.descInput.value.length > 0) {
        if (currentWheelIndex !== 0) resetWheelToBlank();
        elements.descSplitContainer?.classList.add("desc-expanded");
      } else {
        elements.descSplitContainer?.classList.remove("desc-expanded");
      }
    });
    elements.descInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        elements.descInput.blur();
        openPicker("category");
      }
    });

    // Homescreen Category / From / To & Settings Defaults
    elements.btnSelectCategory?.addEventListener("click", () => openPicker("category"));
    elements.btnSelectFrom?.addEventListener("click", () => openPicker("from"));
    elements.btnSelectTo?.addEventListener("click", () => openPicker("to"));

    elements.btnDefaultCategory?.addEventListener("click", () => openPicker("category", true));
    elements.btnDefaultFrom?.addEventListener("click", () => openPicker("from", true));
    elements.btnDefaultTo?.addEventListener("click", () => openPicker("to", true));

    // Round Up Account Pickers & Main Toggle
    elements.btnRoundUpFrom?.addEventListener("click", () => {
      openPicker("from", false, (val) => {
        if (val && val !== "(None)") {
          state.roundUp.from = val;
          writeStorage(STORAGE_KEYS.roundUpFrom, val);
          updateRoundUpSettingsUI();
          updateRoundUpUI();
        }
      }, state.roundUp.from, false, state.roundUp.to);
    });
    elements.btnRoundUpTo?.addEventListener("click", () => {
      openPicker("to", false, (val) => {
        if (val && val !== "(None)") {
          state.roundUp.to = val;
          writeStorage(STORAGE_KEYS.roundUpTo, val);
          updateRoundUpSettingsUI();
          updateRoundUpUI();
        }
      }, state.roundUp.to, false, state.roundUp.from);
    });
    elements.btnRoundUpToggle?.addEventListener("click", () => {
      haptic(12);
      state.roundUp.userToggled = !isRoundUpActive();
      updateRoundUpUI();
    });

    // Picker Overlay Dismiss
    elements.pickerOverlay?.addEventListener("click", (e) => {
      if (e.target === elements.pickerBackdrop || !e.target.closest(".picker-option")) {
        closePicker();
      }
    });

    // Logo Force Refresh (click & Enter/Space keyboard access)
    elements.brandLogo?.addEventListener("click", forceAppUpdate);
    elements.brandLogo?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        forceAppUpdate();
      }
    });

    // Submit & Reset Wheel
    elements.btnSubmit?.addEventListener("click", submitTransaction);
    elements.btnWheelReset?.addEventListener("click", (e) => {
      e.stopPropagation();
      haptic(15);
      elements.btnWheelReset.blur();
      resetTransactionForm();
    });

    // Settings Modal & Toggles
    elements.btnOpenSettings?.addEventListener("click", openSettings);
    elements.btnCloseSettings?.addEventListener("click", closeSettings);
    bindBackdropClose(elements.settingsModal, closeSettings);
    elements.btnSaveSettings?.addEventListener("click", saveSettings);

    elements.hapticsToggle?.addEventListener("change", (e) => {
      state.hapticsEnabled = e.target.checked;
      writeStorage(STORAGE_KEYS.hapticsEnabled, String(state.hapticsEnabled));
      if (state.hapticsEnabled) haptic(15);
    });
    elements.animationsToggle?.addEventListener("change", (e) => {
      state.animationsEnabled = e.target.checked;
      writeStorage(STORAGE_KEYS.animationsEnabled, String(state.animationsEnabled));
      if (state.hapticsEnabled) haptic(12);
    });

    // Easter Egg: 5 taps on version tag toggles Round-Up Savings
    if (elements.settingsVersion) {
      elements.settingsVersion.textContent = APP_VERSION;
      let versionTapCount = 0;
      let lastVersionTapTime = 0;

      elements.settingsVersion.addEventListener("click", () => {
        const now = Date.now();
        if (now - lastVersionTapTime > TIMINGS.EASTER_EGG_MS) versionTapCount = 0;
        lastVersionTapTime = now;
        versionTapCount++;

        if (versionTapCount >= 5) {
          versionTapCount = 0;
          haptic([15, 40, 15]);
          state.roundUp.unlocked = !state.roundUp.unlocked;
          writeStorage(STORAGE_KEYS.roundUpUnlocked, String(state.roundUp.unlocked));
          updateRoundUpSettingsUI();
          updateRoundUpUI();
          showToast(state.roundUp.unlocked ? "Round Up Savings unlocked." : "Round Up Savings hidden.", state.roundUp.unlocked ? "success" : "info");
        } else {
          haptic(10);
        }
      });
    }

    elements.queueBadge?.addEventListener("click", () => processOfflineQueue(true));

    // Recent Transactions & Account Balances Modals
    elements.btnOpenRecent?.addEventListener("click", openRecentModal);
    bindBackdropClose(elements.recentModal, closeRecentModal);
    elements.btnRefreshRecent?.addEventListener("click", () => {
      haptic(12);
      fetchRecentTransactionsFromSheet(true);
    });
    elements.btnUndoRecent?.addEventListener("click", () => {
      const list = getRecentTransactions();
      if (list.length > 0) undoTransaction(list[0]);
    });

    elements.btnOpenBalances?.addEventListener("click", openBalancesModal);
    elements.btnCloseBalances?.addEventListener("click", closeBalancesModal);
    bindBackdropClose(elements.balancesModal, closeBalancesModal);
    elements.btnRefreshBalances?.addEventListener("click", () => {
      haptic(12);
      fetchAccountBalances(true);
    });

    // Quick Fill Settings, Editor & Import/Export
    elements.btnOpenQuickFillSettings?.addEventListener("click", () => {
      closeSettings();
      openQuickFillSettings();
    });
    elements.btnCloseQuickFillSettings?.addEventListener("click", closeQuickFillSettings);
    bindBackdropClose(elements.quickFillSettingsModal, closeQuickFillSettings);
    elements.btnAddQuickFillOption?.addEventListener("click", () => openQuickFillEditor());
    elements.btnCloseQuickFillEditor?.addEventListener("click", closeQuickFillEditor);
    bindBackdropClose(elements.transactionEditorModal, closeQuickFillEditor);
    elements.btnSaveQuickFillOption?.addEventListener("click", saveQuickFillOption);

    bindAtmAmountInput(elements.qfAmountInput, (cents) => { qfEditorCents = cents; });
    elements.btnQfDate?.addEventListener("click", () => openNativeDatePicker(elements.qfDatePicker));
    elements.qfDatePicker?.addEventListener("change", (e) => {
      if (e.target.value) {
        editorTxDate = e.target.value;
        if (elements.qfDateText) elements.qfDateText.textContent = formatHumanDate(editorTxDate);
      }
    });

    [
      { btn: elements.btnQfCategory, field: "category", textEl: elements.qfCatBtnText },
      { btn: elements.btnQfFrom, field: "from", textEl: elements.qfFromBtnText },
      { btn: elements.btnQfTo, field: "to", textEl: elements.qfToBtnText }
    ].forEach(({ btn, field, textEl }) => {
      btn?.addEventListener("click", () => {
        openPicker(field, false, (val) => {
          qfEditorState[field] = val === "(None)" ? "" : val;
          if (textEl) textEl.textContent = qfEditorState[field] || "(None)";
        }, qfEditorState[field]);
      });
    });

    elements.btnDeleteQuickFillOption?.addEventListener("click", () => {
      if (editorMode === "transaction") {
        closeQuickFillEditor();
        if (editorTxOriginal) undoTransaction(editorTxOriginal);
        return;
      }
      if (qfEditorState.id) {
        haptic(15);
        saveQuickFillOptions(getQuickFillOptions().filter((o) => o.id !== qfEditorState.id));
        closeQuickFillEditor();
        renderQuickFillSettingsList();
        showToast("Option deleted.", "info");
      }
    });

    elements.btnExportPresets?.addEventListener("click", exportQuickFillPresets);
    elements.btnImportPresets?.addEventListener("click", openImportModal);
    elements.btnCloseImportPresets?.addEventListener("click", closeImportModal);
    bindBackdropClose(elements.importPresetsModal, closeImportModal);
    elements.btnPasteClipboard?.addEventListener("click", handlePasteClipboardClick);
    elements.btnSubmitFallbackImport?.addEventListener("click", handleFallbackImportSubmit);
    elements.btnConflictKeepAll?.addEventListener("click", () => setAllConflictsChoice("keep"));
    elements.btnConflictReplaceAll?.addEventListener("click", () => setAllConflictsChoice("replace"));
    elements.btnApplyConflictResolution?.addEventListener("click", applyConflictResolution);

    // All Transactions Feed & Filters
    elements.btnSeeAllTransactions?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAllTransactionsPage();
    });
    elements.allTransactionsContainer?.addEventListener("scroll", () => {
      if (allTxRenderOffset >= filteredTransactionsList.length) return;
      const el = elements.allTransactionsContainer;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 250) appendNextAllTxChunk();
    }, { passive: true });
    elements.btnBackToRecent?.addEventListener("click", closeAllTransactionsPage);
    elements.btnRefreshAllTx?.addEventListener("click", () => fetchAllTransactionsFromSheet(true));

    elements.btnOpenAllTxFilter?.addEventListener("click", openAllTxFilterModal);
    elements.btnCloseAllTxFilter?.addEventListener("click", closeAllTxFilterModal);
    bindBackdropClose(elements.allTxFilterModal, closeAllTxFilterModal);
    elements.btnApplyAllTxFilters?.addEventListener("click", applyFilterModal);
    elements.btnResetAllTxFilters?.addEventListener("click", resetAllTxFilters);

    [
      { btn: elements.btnFilterStartDate, picker: elements.filterStartDatePicker, textEl: elements.filterStartDateText, key: "startDate", placeholder: "Start Date" },
      { btn: elements.btnFilterEndDate, picker: elements.filterEndDatePicker, textEl: elements.filterEndDateText, key: "endDate", placeholder: "End Date" }
    ].forEach(({ btn, picker, textEl, key, placeholder }) => {
      btn?.addEventListener("click", () => openNativeDatePicker(picker));
      picker?.addEventListener("change", (e) => {
        filterDraftState[key] = e.target.value || "";
        setPillText(textEl, filterDraftState[key] ? formatHumanDate(filterDraftState[key]) : "", placeholder);
      });
    });

    bindAtmAmountInput(elements.filterMinAmount, (cents) => { filterDraftState.minCents = cents; });
    bindAtmAmountInput(elements.filterMaxAmount, (cents) => { filterDraftState.maxCents = cents; });

    [
      { btn: elements.btnFilterCategory, field: "category", textEl: elements.filterCatText },
      { btn: elements.btnFilterFrom, field: "from", textEl: elements.filterFromText },
      { btn: elements.btnFilterTo, field: "to", textEl: elements.filterToText }
    ].forEach(({ btn, field, textEl }) => {
      btn?.addEventListener("click", () => {
        openPicker(field, false, (val) => {
          filterDraftState[field] = (!val || val === "(None)") ? "" : val;
          setPillText(textEl, filterDraftState[field], "(None)");
        }, filterDraftState[field] || "(None)");
      });
    });

    elements.allTxSearchInput?.addEventListener("input", () => {
      const q = elements.allTxSearchInput.value;
      if (elements.btnClearAllTxSearch) elements.btnClearAllTxSearch.style.display = q ? "block" : "none";
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        allTxFilterState.search = q;
        applyAllTxFiltersAndRender(true);
      }, TIMINGS.SEARCH_DEBOUNCE_MS);
    });
    elements.btnClearAllTxSearch?.addEventListener("click", () => {
      if (elements.allTxSearchInput) elements.allTxSearchInput.value = "";
      if (elements.btnClearAllTxSearch) elements.btnClearAllTxSearch.style.display = "none";
      allTxFilterState.search = "";
      applyAllTxFiltersAndRender(true);
    });

    async function syncAfterLifecycleResume() {
      await reconcileSWBackgroundState();
      isReconcilingBootSync = false;
      updateQueueUI(true);
      if (navigator.onLine) {
        const remaining = getOfflineQueue();
        processOfflineQueue(false, { silent: remaining.length > 0 && remaining.every((it) => it.dispatchedOnUnload) });
      }
    }

    // Network & Visibility Lifecycle
    window.addEventListener("online", () => {
      updateStatus("online", state.sheetName ? `Connected: ${state.sheetName}` : "Online");
      syncAfterLifecycleResume();
    });
    window.addEventListener("offline", () => {
      isReconcilingBootSync = false;
      updateQueueUI(true);
      const pending = getOfflineQueue().length;
      updateStatus("", pending > 0 ? `Offline (${pending} pending)` : "Offline");
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) syncAfterLifecycleResume();
    });
    window.addEventListener("focus", () => {
      syncAfterLifecycleResume();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) syncAfterLifecycleResume();
    });
    window.addEventListener("pagehide", () => {
      if (!state.scriptUrl || !navigator.onLine) return;
      const queue = getOfflineQueue();
      if (!queue.length) return;

      let queuedViaBeacon = false;
      const body = JSON.stringify(buildBatchPayload(queue));
      if (body.length <= 60000) {
        if (navigator.sendBeacon) {
          queuedViaBeacon = navigator.sendBeacon(state.scriptUrl, new Blob([body], { type: "text/plain;charset=utf-8" }));
        } else {
          try {
            fetch(state.scriptUrl, {
              method: "POST",
              mode: "no-cors",
              keepalive: true,
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              body
            });
            queuedViaBeacon = true;
          } catch (_) {}
        }
      }

      if (queuedViaBeacon || inFlightQueueIds.size > 0) {
        const now = Date.now();
        const updatedQueue = queue.map((it) => (
          (queuedViaBeacon || inFlightQueueIds.has(it.id))
            ? { ...it, dispatchedOnUnload: true, dispatchedAt: now }
            : it
        ));
        saveOfflineQueue(updatedQueue);
      }
    });
  }

  // Register Service Worker
  if ("serviceWorker" in navigator) {
    ensureSWMessageListener();
    const registerSW = () => {
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
        .then((reg) => { if (navigator.onLine) reg.update(); })
        .catch((err) => console.log("ServiceWorker registration skipped/failed:", err));
    };
    if (document.readyState === "complete") registerSW();
    else window.addEventListener("load", registerSW);
  }

  // Boot Application
  initTheme();
  syncSystemBarColors();
  setDate(getFormattedDate(new Date()));
  updateAllButtons();
  updateDefaultButtons();
  updateRoundUpSettingsUI();
  updateWheelVisibility();
  initWheelEvents();
  bindEventListeners();

  const initialQueue = getOfflineQueue();
  const shouldDeferInitialBadge = Boolean(navigator.onLine && state.scriptUrl && initialQueue.length > 0);
  isReconcilingBootSync = shouldDeferInitialBadge;
  if (!shouldDeferInitialBadge) {
    updateQueueUI(true);
  }

  (async function initConnectionAndSync() {
    await reconcileSWBackgroundState();
    const remaining = getOfflineQueue();

    if (state.scriptUrl) {
      if (navigator.onLine) {
        syncOptions(false);
        if (remaining.length > 0) {
          const allDispatched = remaining.every((it) => it.dispatchedOnUnload);
          if (!allDispatched) isReconcilingBootSync = false;
          updateQueueUI(!allDispatched);
          processOfflineQueue(false, { silent: allDispatched });
        } else {
          isReconcilingBootSync = false;
          updateQueueUI(true);
        }
      } else {
        isReconcilingBootSync = false;
        updateQueueUI(true);
        updateStatus("", remaining.length > 0 ? `Offline (${remaining.length} pending)` : (state.sheetName ? `Offline (${state.sheetName})` : "Offline"));
      }
    } else {
      isReconcilingBootSync = false;
      updateQueueUI(true);
      updateStatus("", "Tap ⚙ to connect sheet");
    }
  })();
})();
