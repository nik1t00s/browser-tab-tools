const filter = Object.fromEntries(
  ["review-file", "review-source", "scan", "close-rejected", "review-status", "review-lists"]
    .map(id => [id, document.getElementById(id)])
);
const clearReview = document.getElementById("review-clear") ?? document.getElementById("clear");
let ratings = new Map();
let preview = [];
const closed = new Set();
let filterBusy = false;
const emptyMessage = filter["review-status"].textContent;

function showGroup(label, items, expanded = false) {
  const details = document.createElement("details");
  details.open = expanded && items.length > 0;
  const summary = document.createElement("summary");
  summary.textContent = label + " (" + items.length + ")";
  const list = document.createElement("ul");
  for (const { id, url, title, employer, reason, count } of items) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = title || url;
    li.append(link);
    if (employer && employer !== "—") li.append(" — " + employer);
    if (count > 1) li.append(" (вкладок: " + count + ")");
    if (!count) li.append(closed.has(id) ? " (закрыто)" : " (вкладка не открыта)");
    if (reason) li.append(". " + reason);
    list.append(li);
  }
  if (!items.length) {
    const empty = document.createElement("li");
    empty.textContent = "Вакансий нет";
    list.append(empty);
  }
  details.append(summary, list);
  filter["review-lists"].append(details);
}

async function scanReview() {
  preview = [];
  filter["close-rejected"].disabled = true;
  filter["review-lists"].replaceChildren();
  filter["review-status"].textContent = "Сопоставляю открытые вкладки…";
  const tabs = await chrome.tabs.query({ windowType: "normal" });
  const open = new Map();
  for (const tab of tabs) {
    const id = currentVacancy(tab);
    if (!id || !Number.isInteger(tab.id)) continue;
    if (!open.has(id)) open.set(id, []);
    open.get(id).push(tab);
  }

  const groups = { yes: [], maybe: [], reject: [], missing: [] };
  for (const entry of ratings.values()) {
    const tabsForVacancy = open.get(entry.id) ?? [];
    groups[entry.kind].push({ ...entry, count: tabsForVacancy.length });
    if (entry.kind === "reject") {
      for (const tab of tabsForVacancy) preview.push({ id: entry.id, tabId: tab.id });
    }
  }
  showGroup("✅ ДА", groups.yes);
  showGroup("⚠️ ВОЗМОЖНО", groups.maybe);
  showGroup("❌ НЕТ", groups.reject, true);
  if (groups.missing.length) showGroup("Без оценки", groups.missing);
  filter["review-status"].textContent = "Вкладок к закрытию: " + preview.length + ".";
}

function updateClearButton() {
  clearReview.disabled = filterBusy || document.getElementById("start")?.disabled === true;
}

function updateCloseButton() {
  filter["close-rejected"].disabled = filterBusy || !preview.length;
  filter["close-rejected"].textContent = "Закрыть вкладки «❌ НЕТ» (" + preview.length + ")";
}

async function runFilter(action) {
  filterBusy = true;
  filter["scan"].disabled = filter["review-file"].disabled = true;
  updateClearButton();
  updateCloseButton();
  try {
    await action();
  } catch (error) {
    filter["review-status"].textContent = error.message;
  } finally {
    filterBusy = false;
    filter["review-file"].disabled = false;
    filter["scan"].disabled = !ratings.size;
    updateClearButton();
    updateCloseButton();
  }
}

function resetReview() {
  preview = [];
  ratings = new Map();
  closed.clear();
  filter["review-file"].value = "";
  filter["scan"].disabled = true;
  filter["review-lists"].replaceChildren();
  filter["review-source"].textContent = "";
  filter["review-status"].textContent = emptyMessage;
  updateCloseButton();
}

async function closeRejected() {
  const planned = preview;
  preview = [];
  let count = 0;
  for (const { id, tabId } of planned) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (currentVacancy(tab) !== id || ratings.get(id)?.kind !== "reject") continue;
      await chrome.tabs.remove(tabId);
      closed.add(id);
      count++;
    } catch {
      // The tab may have already closed or become unavailable.
    }
  }
  await scanReview();
  filter["review-status"].textContent = "Закрыто: " + count + " из " + planned.length + ". "
    + filter["review-status"].textContent;
}

filter["scan"].addEventListener("click", () => runFilter(scanReview));
filter["close-rejected"].addEventListener("click", () => runFilter(closeRejected));
filter["review-file"].addEventListener("change", () => {
  const file = filter["review-file"].files[0];
  if (!file) return;
  return runFilter(async () => {
    resetReview();
    ratings = parseReview(await file.text());
    filter["review-source"].textContent = "Файл: " + file.name + " · " + ratings.size + " вакансий";
    await scanReview();
  });
});
clearReview.addEventListener("click", () => {
  if (typeof resetExport === "function") resetExport();
  resetReview();
});
updateCloseButton();
