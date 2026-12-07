"use strict";

function escapeHtml(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function getWebUrl(tab) {
  for (const address of [tab.pendingUrl, tab.url]) {
    if (!address) continue;

    try {
      const url = new URL(address);
      if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    } catch {
      // An invalid URL can occur while a tab is still opening.
    }
  }
  return null;
}

function collectTabs(tabs) {
  const windows = new Map();
  let skipped = 0;
  let unnamed = 0;
  const sorted = [...tabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index);

  for (const tab of sorted) {
    const url = tab.incognito ? null : getWebUrl(tab);
    if (!url) {
      skipped++;
      continue;
    }

    const name = tab.workspaceName?.trim();
    const id = tab.workspaceId == null || tab.workspaceId === "" ? null : String(tab.workspaceId);
    const workspaceKey = id !== null ? `id:${id}` : name ? `name:${name}` : "unknown";
    if (!name && id === null) unnamed++;

    if (!windows.has(tab.windowId)) windows.set(tab.windowId, new Map());
    const workspaces = windows.get(tab.windowId);
    if (!workspaces.has(workspaceKey)) {
      const fallbackName = id === null ? "Без данных о пространстве" : `Пространство ${id}`;
      workspaces.set(workspaceKey, { name: name || fallbackName, tabs: [] });
    }
    const workspace = workspaces.get(workspaceKey);
    if (name) workspace.name = name;
    workspace.tabs.push({ title: tab.title?.trim() || url, url });
  }

  const folders = [];
  let windowNumber = 0;
  for (const workspaces of windows.values()) {
    windowNumber++;
    for (const workspace of workspaces.values()) {
      const name = windows.size > 1 ? `Окно ${windowNumber} — ${workspace.name}` : workspace.name;
      folders.push({ name, tabs: workspace.tabs });
    }
  }
  return { folders, skipped, unnamed };
}

function makeBookmarks(folders) {
  const lines = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Вкладки Opera</TITLE>",
    "<H1>Вкладки Opera</H1>",
    "<DL><p>",
    "    <DT><H3>Вкладки Opera</H3>",
    "    <DL><p>",
  ];
  for (const folder of folders) {
    lines.push(`        <DT><H3>${escapeHtml(folder.name)}</H3>`, "        <DL><p>");
    for (const { title, url } of folder.tabs) {
      lines.push(`            <DT><A HREF="${escapeHtml(url)}">${escapeHtml(title)}</A>`);
    }
    lines.push("        </DL><p>");
  }
  lines.push("    </DL><p>", "</DL><p>", "");
  return lines.join("\n");
}

async function prepareExport() {
  const status = document.getElementById("status");
  const list = document.getElementById("folders");
  const save = document.getElementById("save");

  try {
    const tabs = await chrome.tabs.query({ windowType: "normal" });
    const { folders, skipped, unnamed } = collectTabs(tabs);
    const count = folders.reduce((sum, folder) => sum + folder.tabs.length, 0);
    if (count === 0) {
      status.textContent = "В обычных окнах Opera нет веб-вкладок для экспорта.";
      return;
    }

    const message = [`Веб-вкладок: ${count}. Папок: ${folders.length}.`];
    if (skipped) message.push(`Пропущено служебных, приватных и других вкладок: ${skipped}.`);
    if (unnamed) message.push(`Для ${unnamed} вкладок Opera не сообщила пространство.`);
    status.textContent = message.join(" ");

    for (const folder of folders) {
      const item = document.createElement("li");
      item.textContent = `${folder.name} (${folder.tabs.length})`;
      list.append(item);
    }

    save.addEventListener("click", () => {
      const file = new Blob([makeBookmarks(folders)], { type: "text/html;charset=utf-8" });
      const address = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = address;
      link.download = "opera-tabs-for-floorp.html";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(address), 30000);
    });
    save.disabled = false;
  } catch (error) {
    status.textContent = `Не удалось прочитать вкладки: ${error.message}`;
  }
}

void prepareExport();
