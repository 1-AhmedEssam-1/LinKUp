const html = document.documentElement;
const themeToggle = document.getElementById("themeToggle");
const themeIcon = themeToggle.querySelector(".theme-icon");
const themeText = themeToggle.querySelector(".theme-text");

function setTheme(theme) {
  html.dataset.theme = theme;
  const isDark = theme === "dark";

  themeIcon.textContent = isDark ? "☾" : "☀";
  themeText.textContent = isDark ? "Dark theme" : "Light theme";
  themeToggle.setAttribute("aria-label", `${isDark ? "Dark" : "Light"} theme selected. Switch theme`);
  localStorage.setItem("linkup-theme", theme);
}

const savedTheme = localStorage.getItem("linkup-theme") || "light";
setTheme(savedTheme);

themeToggle.addEventListener("click", () => {
  setTheme(html.dataset.theme === "dark" ? "light" : "dark");
});

const forms = document.querySelectorAll(".auth-form");

function selectAuthForm(name) {
  forms.forEach((form) => {
    const selected = form.id === `${name}Form`;
    form.classList.toggle("active", selected);
    form.hidden = !selected;
  });
}

document.querySelectorAll("[data-switch-tab]").forEach((button) => {
  button.addEventListener("click", () => selectAuthForm(button.dataset.switchTab));
});

document.querySelectorAll(".password-toggle").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.getElementById(button.dataset.passwordTarget);
    const showPassword = input.type === "password";

    input.type = showPassword ? "text" : "password";
    button.textContent = showPassword ? "Hide" : "Show";
    button.setAttribute("aria-label", `${showPassword ? "Hide" : "Show"} password`);
  });
});

const featureSlides = [...document.querySelectorAll("[data-slide]")];
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

if (featureSlides.length > 1 && !prefersReducedMotion) {
  let activeSlide = 0;
  window.setInterval(() => {
    const outgoingSlide = featureSlides[activeSlide];
    const nextSlideIndex = (activeSlide + 1) % featureSlides.length;
    const incomingSlide = featureSlides[nextSlideIndex];

    outgoingSlide.classList.remove("is-active");
    outgoingSlide.classList.add("is-exiting");
    outgoingSlide.setAttribute("aria-hidden", "true");

    incomingSlide.classList.remove("is-exiting");
    incomingSlide.classList.add("is-active");
    incomingSlide.setAttribute("aria-hidden", "false");

    window.setTimeout(() => outgoingSlide.classList.remove("is-exiting"), 1100);
    activeSlide = nextSlideIndex;
  }, 6200);
}

document.querySelectorAll(".auth-form").forEach((form) => {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
  });
});
