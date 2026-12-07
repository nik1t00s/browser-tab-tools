"use strict";

const ui = Object.fromEntries(
  ["controls", "search", "select", "clear", "category", "assign", "count", "list", "save", "status"]
    .map(id => [id, document.getElementById(id)])
);
const rows = [];
const selected = new Set();

function visibleRows() {
  const keyword = ui.search.value.trim().toLocaleLowerCase();
  return rows.filter(row => [row.title, row.url, row.category]
    .some(value => value.toLocaleLowerCase().includes(keyword)));
}

function updateCount() {
  ui.count.textContent = "Выбрано " + selected.size + " из " + rows.length;
  ui.save.disabled = selected.size === 0;
  ui.assign.disabled = selected.size === 0;
}

function render() {
  const fragment = document.createDocumentFragment();
  for (const row of visibleRows()) {
    const label = document.createElement("label");
    label.className = "row";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected.has(row.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(row.id);
      else selected.delete(row.id);
      updateCount();
    });
    const details = document.createElement("span");
    details.textContent = row.title;
    const hint = document.createElement("small");
    hint.textContent = row.category + " · " + row.url;
    details.append(hint);
    label.append(checkbox, details);
    fragment.append(label);
  }
  ui.list.replaceChildren(fragment);
  updateCount();
}

async function readTabs() {
  const windowId = Number(new URL(location.href).searchParams.get("window"));
  if (!Number.isInteger(windowId) || windowId <= 0) throw new Error("Открой экспорт через значок расширения.");
  const tabs = await chrome.tabs.query({windowId});
  let groups = new Map();
  try {
    const items = await chrome.tabGroups.query({windowId});
    groups = new Map(items.map(group => [group.id, group.title]));
  } catch {
    // Dia may expose tabs without the Chromium tab-group metadata.
  }
  for (const tab of tabs.sort((left, right) => left.index - right.index)) {
    if (tab.incognito || tab.id == null || !/^https?:\/\//i.test(tab.url || "")) continue;
    const category = tab.groupId >= 0
      ? groups.get(tab.groupId) || "Группа " + tab.groupId
      : "Без категории";
    rows.push({id: tab.id, title: tab.title || tab.url, url: tab.url, category});
  }
  render();
  ui.controls.disabled = rows.length === 0;
  ui.status.textContent = rows.length ? "" : "В этом окне нет доступных веб-вкладок.";
}

function capturePage() {
  const root = document.body;
  if (!root || /^(EMBED|OBJECT)$/.test(root.firstElementChild?.tagName || "") && root.children.length === 1) {
    return {url: location.href, text: "", embedded: true};
  }
  const text = root.innerText.trim();
  const limit = 500000;
  return {url: location.href, title: document.title, text: text.slice(0, limit), truncated: text.length > limit};
}

async function captureTab(row) {
  let timer;
  try {
    const tab = await chrome.tabs.get(row.id);
    if (tab.url !== row.url || tab.pendingUrl && tab.pendingUrl !== row.url) {
      throw new Error("Адрес вкладки изменился. Открой список заново.");
    }
    if (tab.discarded || tab.status === "loading") {
      throw new Error("Страница выгружена или ещё загружается. Открой вкладку и повтори экспорт.");
    }
    const [frame] = await Promise.race([
      chrome.scripting.executeScript({target: {tabId: row.id}, func: capturePage}),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Страница не ответила за 15 секунд.")), 15000);
      }),
    ]);
    const result = frame?.result;
    if (!result || result.url !== row.url) throw new Error("Страница сменилась во время чтения.");
    if (!result.text) throw new Error("На странице нет доступного текста.");
    return {...row, ...result, title: result.title || row.title};
  } catch (error) {
    const message = error.message || "Не удалось прочитать страницу.";
    const hint = /Cannot access contents|permission to access|host permission/i.test(message)
      ? "Dia ограничил доступ. В сведениях расширения проверь «Доступ к сайтам» для этого домена. "
      : "";
    return {...row, error: hint + message};
  } finally {
    clearTimeout(timer);
  }
}

function markdownLabel(text) {
  return String(text).replace(/[\r\n\u0000-\u001f]/g, " ").replace(/[\\<>&\x60*_[\]#!|~]/g, "\\$&");
}

function textBlock(text) {
  const longest = (text.match(/~{3,}/g) || []).reduce((max, run) => Math.max(max, run.length), 2);
  const fence = "~".repeat(longest + 1);
  return fence + "text\n" + text + "\n" + fence;
}

function makeMarkdown(results) {
  const byCategory = new Map();
  for (const item of results) {
    if (!byCategory.has(item.category)) byCategory.set(item.category, []);
    byCategory.get(item.category).push(item);
  }
  const lines = ["# Экспорт страниц", "", "Дата: " + new Date().toLocaleString("ru-RU"), ""];
  for (const [category, pages] of byCategory) {
    lines.push("## " + markdownLabel(category), "");
    for (const page of pages) {
      lines.push("### " + markdownLabel(page.title), "", "Источник: " + markdownLabel(page.url), "");
      if (page.error) lines.push("Пропущено: " + markdownLabel(page.error));
      else {
        if (page.truncated) lines.push("Сохранены первые 500 000 символов.", "");
        lines.push(textBlock(page.text));
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

function download(results) {
  const url = URL.createObjectURL(new Blob([makeMarkdown(results)], {type: "text/markdown;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "dia-pages-" + new Date().toISOString().replace(/[:.]/g, "-") + ".md";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function exportSelection() {
  const batch = rows.filter(row => selected.has(row.id));
  if (!batch.length) return;
  ui.controls.disabled = true;
  try {
    ui.status.textContent = "Читаю 0 из " + batch.length + "… Не закрывай эту вкладку.";
    const results = [];
    for (const row of batch) {
      results.push(await captureTab(row));
      ui.status.textContent = "Прочитано " + results.length + " из " + batch.length + "…";
    }
    download(results);
    const skipped = results.filter(row => row.error).length;
    const truncated = results.filter(row => row.truncated).length;
    ui.status.textContent = "Скачивание запущено. С текстом: " + (results.length - skipped)
      + ". Пропущено: " + skipped + ". Сокращено: " + truncated + ".";
  } catch (error) {
    ui.status.textContent = "Ошибка экспорта: " + error.message;
  } finally {
    ui.controls.disabled = false;
  }
}

ui.search.addEventListener("input", render);
ui.select.addEventListener("click", () => {
  for (const row of visibleRows()) selected.add(row.id);
  render();
});
ui.clear.addEventListener("click", () => {
  selected.clear();
  render();
});
ui.assign.addEventListener("click", () => {
  const category = ui.category.value.trim() || "Без категории";
  for (const row of rows) if (selected.has(row.id)) row.category = category;
  render();
});
ui.save.addEventListener("click", exportSelection);
readTabs().catch(error => {
  ui.status.textContent = "Не удалось получить вкладки: " + error.message;
});


chrome.tabs.onRemoved.addListener(tabId => {
  const index = rows.findIndex(row => row.id === tabId);
  if (index < 0) return;
  rows.splice(index, 1);
  selected.delete(tabId);
  render();
});
