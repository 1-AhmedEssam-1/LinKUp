const html = document.documentElement;
const dashboard = document.querySelector(".messenger-dashboard");
const themeToggle = document.getElementById("themeToggle");

function readSavedTheme() {
  try {
    return localStorage.getItem("linkup-theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function setTheme(theme, save = true) {
  const selectedTheme = theme === "dark" ? "dark" : "light";
  const isDark = selectedTheme === "dark";
  html.dataset.theme = selectedTheme;

  if (themeToggle) {
    const icon = themeToggle.querySelector(".theme-icon");
    const text = themeToggle.querySelector(".theme-text");
    if (icon) icon.textContent = isDark ? "☾" : "☀";
    if (text) text.textContent = `${isDark ? "Dark" : "Light"} theme`;
    themeToggle.setAttribute("aria-label", `${isDark ? "Dark" : "Light"} theme active. Activate to switch theme`);
    themeToggle.setAttribute("aria-pressed", String(isDark));
  }

  if (save) {
    try {
      localStorage.setItem("linkup-theme", selectedTheme);
    } catch {
      // The selected theme still applies for this page if storage is unavailable.
    }
  }
}

setTheme(readSavedTheme(), false);
themeToggle?.addEventListener("click", () => {
  setTheme(html.dataset.theme === "dark" ? "light" : "dark");
});

const search = document.getElementById("conversationSearch");
const cards = [...document.querySelectorAll(".conversation-card")];
const emptySearchState = document.getElementById("emptySearchState");
const filterTabs = [...document.querySelectorAll(".filter-tab")];
let activeFilter = "chats";

function unreadCount(card) {
  return Math.max(0, Number.parseInt(card.dataset.unread ?? "0", 10) || 0);
}

function updateUnreadCounters() {
  const counts = { chats: 0, groups: 0 };
  cards.forEach((card) => {
    const category = card.dataset.kind === "group" ? "groups" : "chats";
    counts[category] += unreadCount(card);
  });

  [
    ["chatUnreadCount", counts.chats],
    ["groupUnreadCount", counts.groups],
  ].forEach(([id, count]) => {
    const badge = document.getElementById(id);
    if (!badge) return;
    badge.textContent = String(count);
    badge.hidden = count === 0;
    badge.setAttribute("aria-label", `${count} unread ${count === 1 ? "message" : "messages"}`);
  });
}

function filterConversations() {
  const query = search?.value.trim().toLowerCase() ?? "";
  let visibleCount = 0;

  cards.forEach((card) => {
    const matchesQuery = (card.dataset.name ?? "").toLowerCase().includes(query);
    const isGroup = card.dataset.kind === "group";
    const matchesFilter = (activeFilter === "chats" && !isGroup)
      || (activeFilter === "groups" && isGroup)
      || (activeFilter === "unread" && unreadCount(card) > 0)
      || (activeFilter === "archive" && card.dataset.archived === "true");
    const visible = matchesQuery && matchesFilter;
    card.hidden = !visible;
    if (visible) visibleCount += 1;
  });

  if (emptySearchState) emptySearchState.hidden = visibleCount > 0;
}

filterConversations();
updateUnreadCounters();

function selectFilter(tab) {
  activeFilter = tab.dataset.filter ?? tab.textContent.trim().toLowerCase();
  filterTabs.forEach((item) => {
    const selected = item === tab;
    item.classList.toggle("active", selected);
    item.setAttribute("aria-selected", String(selected));
  });
  filterConversations();

  const hasVisibleSelection = cards.some((card) => card.classList.contains("active") && !card.hidden);
  const firstVisibleCard = cards.find((card) => !card.hidden);
  if (!hasVisibleSelection && firstVisibleCard) openConversation(firstVisibleCard, false);
}

search?.addEventListener("input", filterConversations);

const chatName = document.querySelector(".chat-person strong");
const chatStatus = document.querySelector(".chat-person span");
const chatAvatar = document.querySelector(".chat-header .avatar");
const messageArea = document.getElementById("messageArea");
let activeConversation = cards.find((card) => card.classList.contains("active")) ?? cards[0] ?? null;

const mockThreads = {
  "Maya Chen": [
    { direction: "incoming", text: "Hey! Did you get a chance to look at the latest updates?", time: "10:38 AM" },
    { direction: "outgoing", text: "Yes! The new layout looks really clean. I especially like the softer blue tones.", time: "10:40 AM" },
    { direction: "incoming", text: "That sounds good to me!", time: "10:42 AM" },
  ],
  "Design Team": [
    { direction: "incoming", sender: "Leo", text: "Uploaded the new screens", time: "9:18 AM" },
    { direction: "incoming", sender: "Mia", text: "The updated message flow is ready for feedback.", time: "9:21 AM" },
    { direction: "outgoing", sender: "You", text: "Thanks! I’ll review the screens today.", time: "9:25 AM" },
  ],
  "Noah Williams": [
    { direction: "incoming", text: "Voice message · 0:24", time: "Yesterday" },
    { direction: "outgoing", text: "I’ll listen to it soon!", time: "Yesterday" },
  ],
  "Weekend Plans": [
    { direction: "incoming", sender: "Mia", text: "Saturday works for me", time: "Mon" },
    { direction: "outgoing", sender: "You", text: "Great, see you then!", time: "Mon" },
  ],
};

function renderConversation(card) {
  if (!messageArea) return;

  const isGroup = card.dataset.kind === "group";
  const messages = mockThreads[card.dataset.name] ?? [];
  const separator = document.createElement("div");
  separator.className = "date-separator";
  const dateLabel = document.createElement("span");
  dateLabel.textContent = "Today";
  separator.append(dateLabel);
  messageArea.replaceChildren(separator);

  messages.forEach((message) => {
    const row = document.createElement("article");
    row.className = `message-row ${message.direction}`;
    const content = document.createElement("div");
    content.className = "message-content";

    if (isGroup && message.sender) {
      const sender = document.createElement("div");
      sender.className = "message-sender";
      sender.textContent = message.sender;
      content.append(sender);
    }

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = message.text;
    const time = document.createElement("time");
    time.textContent = message.time;
    content.append(bubble, time);
    row.append(content);
    messageArea.append(row);
  });

  messageArea.scrollTop = messageArea.scrollHeight;
}

function openConversation(card, showChat = true) {
  activeConversation = card;
  cards.forEach((item) => item.classList.toggle("active", item === card));
  renderConversation(card);

  if (chatName) chatName.textContent = card.dataset.name ?? "Conversation";

  const selectedAvatar = card.querySelector(".avatar");
  if (selectedAvatar && chatAvatar) {
    chatAvatar.className = selectedAvatar.className;
    chatAvatar.textContent = selectedAvatar.textContent.trim();
  }

  if (chatStatus) {
    const isGroup = selectedAvatar?.classList.contains("group-avatar") ?? false;
    const statusDot = document.createElement("i");
    statusDot.setAttribute("aria-hidden", "true");
    chatStatus.replaceChildren(statusDot, document.createTextNode(isGroup ? " Group chat" : " Online"));
  }

  if (showChat && unreadCount(card) > 0) {
    card.dataset.unread = "0";
    card.querySelector(".unread-badge")?.remove();
    updateUnreadCounters();
    filterConversations();
  }

  if (showChat) dashboard?.classList.add("chat-open");
}

cards.forEach((card) => {
  card.addEventListener("click", () => openConversation(card));
});

filterTabs.forEach((tab) => {
  tab.addEventListener("click", () => selectFilter(tab));
});

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach((navItem) => {
      navItem.classList.toggle("active", navItem === item);
    });

    const section = item.dataset.section ?? "Chats";
    const sectionTitle = document.getElementById("sectionTitle");
    if (sectionTitle) sectionTitle.textContent = section;
    dashboard?.classList.remove("chat-open");

    const destinationFilter = section === "Groups" ? "groups" : "chats";
    const matchingTab = filterTabs.find((tab) => (tab.dataset.filter ?? tab.textContent.trim().toLowerCase()) === destinationFilter);
    if (matchingTab) selectFilter(matchingTab);
  });
});

document.getElementById("logoutButton")?.addEventListener("click", () => {
  window.location.assign("homepage.html");
});

document.getElementById("newConversation")?.addEventListener("click", () => {
  search?.focus();
});

document.getElementById("backButton")?.addEventListener("click", () => {
  dashboard?.classList.remove("chat-open");
});

const composer = document.getElementById("composer");
const messageInput = document.getElementById("messageInput");

messageInput?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    composer?.requestSubmit();
  }
});

composer?.addEventListener("submit", (event) => {
  event.preventDefault();

  const text = messageInput?.value.trim() ?? "";
  if (!text || !messageArea || !messageInput) return;

  const threadName = activeConversation?.dataset.name ?? "Maya Chen";
  const thread = mockThreads[threadName] ?? (mockThreads[threadName] = []);
  thread.push({
    direction: "outgoing",
    sender: activeConversation?.dataset.kind === "group" ? "You" : undefined,
    text,
    time: "Just now",
  });

  messageInput.value = "";
  if (activeConversation) renderConversation(activeConversation);
});
