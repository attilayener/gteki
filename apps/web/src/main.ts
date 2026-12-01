import "./styles.css";
import { initialLang, strings } from "./i18n.ts";
import { App } from "./ui/app.ts";

const root = document.getElementById("app")!;
new App(root).start().catch((err) => {
  const lang = initialLang();
  const t = strings(lang).startupError;
  document.documentElement.lang = lang;
  root.className = "startup-error";
  const card = document.createElement("section");
  card.setAttribute("role", "alert");
  const title = document.createElement("h1");
  title.textContent = t.title;
  const hint = document.createElement("p");
  hint.textContent = t.hint;
  const detail = document.createElement("small");
  detail.className = "startup-error-detail";
  detail.textContent = String(err);
  card.append(title, hint, detail);
  root.replaceChildren(card);
  console.error(err);
});
