const slides = [...document.querySelectorAll(".hero-slide")];
const dots = [...document.querySelectorAll(".hero-dots button")];
const current = document.querySelector("#slide-current");
let activeSlide = 0;
let carouselTimer;

// Keep non-visible carousel imagery out of the critical mobile loading path.
function loadDeferredSlides() {
  slides.slice(1).forEach((slide) => {
    if (slide.dataset.slideImage) slide.style.setProperty("--slide-image", `url('${slide.dataset.slideImage}')`);
  });
  if (slides.length) restartCarousel();
}
window.addEventListener("load", () => {
  if ("requestIdleCallback" in window) requestIdleCallback(loadDeferredSlides, { timeout: 2500 });
  else setTimeout(loadDeferredSlides, 1);
}, { once: true });

function showSlide(index) {
  activeSlide = (index + slides.length) % slides.length;
  slides.forEach((slide, i) => slide.classList.toggle("active", i === activeSlide));
  dots.forEach((dot, i) => dot.classList.toggle("active", i === activeSlide));
  if (current) current.textContent = String(activeSlide + 1).padStart(2, "0");
}
function restartCarousel() {
  clearInterval(carouselTimer);
  carouselTimer = setInterval(() => showSlide(activeSlide + 1), 5500);
}
document.querySelector("#hero-prev")?.addEventListener("click", () => { showSlide(activeSlide - 1); restartCarousel(); });
document.querySelector("#hero-next")?.addEventListener("click", () => { showSlide(activeSlide + 1); restartCarousel(); });
dots.forEach((dot) => dot.addEventListener("click", () => { showSlide(Number(dot.dataset.slide)); restartCarousel(); }));

const mobileMenuButton = document.querySelector(".header .menu, .store-header .menu");
let mobileMenuPanel = document.querySelector(".mobile-menu-panel");
if (mobileMenuButton && !mobileMenuPanel) {
  const sourceNavigation = document.querySelector(".header nav, .store-header nav");
  mobileMenuPanel = document.createElement("nav");
  mobileMenuPanel.className = "mobile-menu-panel";
  mobileMenuPanel.setAttribute("aria-label", "Menu de navegação no celular");
  mobileMenuPanel.hidden = true;
  mobileMenuPanel.innerHTML = sourceNavigation?.innerHTML || "";
  mobileMenuButton.closest("header")?.insertAdjacentElement("afterend", mobileMenuPanel);
}
mobileMenuButton?.setAttribute("aria-expanded", "false");
// Navigation follows the published category list, not the old static demo links.
const categoryMenus = [...document.querySelectorAll('.header nav, .store-header nav, .mobile-menu-panel, .category-tabs')];
categoryMenus.forEach(nav => nav.querySelectorAll('a[href*="categoria="]').forEach(link => { link.hidden = true; link.style.display = 'none'; }));
fetch('/api/categories', {cache:'no-store'}).then(response => {
  if (!response.ok) throw new Error('Categorias indisponíveis');
  return response.json();
}).then(data => {
  categoryMenus.forEach(nav => {
    const previous = [...nav.querySelectorAll('a[href*="categoria="]')];
    const anchor = previous[0] || nav.firstChild;
    const links = document.createDocumentFragment();
    data.categories.forEach(category => {
      const link = document.createElement('a');
      link.href = 'catalogo.html?categoria=' + encodeURIComponent(category.slug);
      link.textContent = category.name;
      const selected=new URLSearchParams(location.search).get('categoria')===category.slug;
      link.classList.toggle('active',selected);
      if(selected)link.setAttribute('aria-current','page');
      link.addEventListener('click', () => {
        mobileMenuPanel?.setAttribute('hidden','');
        mobileMenuButton?.setAttribute('aria-expanded','false');
      });
      links.append(link);
    });
    nav.insertBefore(links, anchor);
    previous.forEach(link => link.remove());
  });
}).catch(error => console.warn('Não foi possível atualizar o menu de categorias.', error));
mobileMenuButton?.addEventListener("click", () => {
  if (!mobileMenuPanel) return;
  const willOpen = mobileMenuPanel.hasAttribute("hidden");
  mobileMenuPanel.toggleAttribute("hidden", !willOpen);
  mobileMenuPanel.classList.toggle("open", willOpen);
  mobileMenuButton.setAttribute("aria-expanded", String(willOpen));
  mobileMenuButton.setAttribute("aria-label", willOpen ? "Fechar menu" : "Abrir menu");
});
mobileMenuPanel?.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => {
  mobileMenuPanel.setAttribute("hidden", "");
  mobileMenuButton.setAttribute("aria-expanded", "false");
}));

const money = (value) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const getCart = () => JSON.parse(localStorage.getItem("elegance-cart") || "[]");
const saveCart = (cart) => {
  localStorage.setItem("elegance-cart", JSON.stringify(cart));
  document.querySelectorAll(".cart-count").forEach((el) => {
    el.textContent = cart.reduce((sum, item) => sum + item.qty, 0);
  });
};
saveCart(getCart());

document.querySelectorAll(".favorite").forEach((button) => button.addEventListener("click", (event) => {
  event.preventDefault();
  button.classList.toggle("active");
  button.textContent = button.classList.contains("active") ? "♥" : "♡";
}));
document.querySelector(".search-toggle")?.addEventListener("click", () => {
  document.querySelector(".search-panel")?.classList.toggle("open");
  document.querySelector("#product-search")?.focus();
});

const query = new URLSearchParams(location.search);
const category = query.get("categoria");
document.querySelectorAll(".store-header nav a, .category-tabs a").forEach((link) => {
  const linkUrl = new URL(link.getAttribute("href"), location.href);
  const linkCategory = linkUrl.searchParams.get("categoria");
  const isActive = category ? linkCategory === category : !linkCategory;
  link.classList.toggle("active", isActive);
  if (isActive) link.setAttribute("aria-current", "page");
});
if (category) {
  document.querySelectorAll(".catalog-grid article").forEach((card) => {
    card.hidden = !card.dataset.category.split(/\s+/).includes(category);
  });
}
document.querySelector("#product-search")?.addEventListener("input", (event) => {
  const term = event.target.value.toLowerCase();
  document.querySelectorAll(".catalog-grid article").forEach((card) => {
    card.hidden = !card.dataset.name.toLowerCase().includes(term);
  });
});

const products = {
  "brinco-aura": ["Brinco Geométrico Aura", 189.90, "assets/produto-brinco-aura.png"],
  "anel-lumiere": ["Anel Três Aros Lumière", 159.90, "assets/produto-anel-lumiere.png"],
  "colar-elise": ["Colar Ponto de Luz Élise", 219.90, "assets/produto-colar-elise.png"],
  "pulseira-essencia": ["Pulseira Essência", 179.90, "assets/produto-pulseira-essencia.png"]
};
const selected = products[query.get("produto")];
if (selected && document.querySelector("#detail-name")) {
  document.querySelector("#detail-name").textContent = selected[0];
  document.querySelector("#detail-price").textContent = money(selected[1]);
  document.querySelector("#detail-image").src = selected[2];
  const add = document.querySelector(".add-cart");
  add.dataset.product = selected[0];
  add.dataset.price = selected[1];
  add.dataset.image = selected[2];
}

document.querySelectorAll("[data-qty]").forEach((button) => button.addEventListener("click", () => {
  const value = button.parentElement.querySelector("span");
  value.textContent = Math.max(1, Number(value.textContent) + Number(button.dataset.qty));
}));
let personalizationUpload = null;
let personalizationObjectUrl = null;
const personalizationInput = document.querySelector("#engraving-image");
let engravingInput = document.querySelector("#engraving-text");
if (engravingInput?.tagName === "INPUT") {
  const engravingTextarea = document.createElement("textarea");
  engravingTextarea.id = engravingInput.id;
  engravingTextarea.maxLength = Number(engravingInput.maxLength) || 80;
  engravingTextarea.placeholder = engravingInput.placeholder;
  engravingTextarea.rows = 3;
  engravingTextarea.setAttribute("aria-label", "Texto que deseja gravar");
  engravingInput.replaceWith(engravingTextarea);
  engravingInput = engravingTextarea;
}
const personalizationMessage = document.querySelector(".personalization-message");
const personalizationPreview = document.querySelector(".personalization-preview");
const livePersonalization = document.querySelector(".live-personalization");
const liveEngravingText = document.querySelector(".live-engraving-text");
const liveEngravingImage = document.querySelector(".live-engraving-image");
let selectedNameCount = 1;
document.addEventListener("click", (event) => {
  const option = event.target.closest("[data-name-count]");
  if (!option) return;
  selectedNameCount = Number(option.dataset.nameCount) || 1;
  option.closest(".name-count-options")?.querySelectorAll("[data-name-count]").forEach((item) => {
    const active = item === option;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  const label = option.closest(".name-count-personalization")?.querySelector("[data-name-count-label]");
  if (label) label.textContent = `${selectedNameCount} ${option.dataset.countUnit==='filho'?(selectedNameCount===1?'filho':'filhos'):(selectedNameCount === 1 ? "Nome" : "Nomes")}`;
});
function updateLivePersonalization() {
  if (!livePersonalization || !liveEngravingText || !liveEngravingImage) return;
  const text = engravingInput?.value.trim() || "";
  liveEngravingText.textContent = text;
  liveEngravingText.hidden = !text;
  livePersonalization.hidden = !text && !personalizationObjectUrl;
}
engravingInput?.addEventListener("input", updateLivePersonalization);
personalizationInput?.addEventListener("change", async () => {
  const file = personalizationInput.files?.[0];
  personalizationUpload = null;
  if (personalizationObjectUrl) URL.revokeObjectURL(personalizationObjectUrl);
  personalizationObjectUrl = null;
  liveEngravingImage.hidden = true;
  liveEngravingImage.removeAttribute("src");
  if (!file) { liveEngravingImage.hidden = true; liveEngravingImage.removeAttribute("src"); updateLivePersonalization(); return; }
  if (file.size > 5 * 1024 * 1024) { personalizationMessage.textContent = "A imagem deve ter no máximo 5 MB."; personalizationInput.value = ""; updateLivePersonalization(); return; }
  personalizationObjectUrl = URL.createObjectURL(file);
  liveEngravingImage.src = personalizationObjectUrl;
  liveEngravingImage.hidden = false;
  updateLivePersonalization();
  const add = document.querySelector(".add-cart");
  const data = new FormData(); data.append("product_id", add?.dataset.id || ""); data.append("image", file);
  personalizationMessage.textContent = "Enviando a imagem com segurança…";
  personalizationInput.disabled = true;
  try {
    const response = await fetch("/api/personalization/upload", { method: "POST", body: data });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "Não foi possível enviar a imagem.");
    personalizationUpload = result.upload;
    personalizationPreview.querySelector("img").src = personalizationObjectUrl;
    personalizationPreview.querySelector("b").textContent = file.name;
    personalizationPreview.hidden = false; personalizationMessage.textContent = "Imagem pronta para a fotogravação.";
  } catch (error) { personalizationMessage.textContent = error.message; personalizationInput.value = ""; }
  finally { personalizationInput.disabled = false; }
});
personalizationPreview?.querySelector("button")?.addEventListener("click", () => {
  personalizationUpload = null; personalizationInput.value = ""; personalizationPreview.hidden = true; personalizationMessage.textContent = "";
  if (personalizationObjectUrl) URL.revokeObjectURL(personalizationObjectUrl);
  personalizationObjectUrl = null; liveEngravingImage.hidden = true; liveEngravingImage.removeAttribute("src"); updateLivePersonalization();
});
document.querySelector(".add-cart")?.addEventListener("click", (event) => {
  const button = event.currentTarget;
  const qty = Number(document.querySelector(".quantity span")?.textContent || 1);
  const engravingText = document.querySelector("#engraving-text")?.value.trim() || "";
  const nameCountEnabled = button.dataset.engravingNameCountEnabled === "true";
  const engravingNames = engravingText.split(",").map((name) => name.trim()).filter(Boolean);
  if (button.dataset.engravingTextRequired === "true" && !engravingText) {
    const panel = document.querySelector(".photo-personalization");
    if (panel) panel.open = true;
    personalizationMessage.textContent = button.dataset.engravingNameCountEnabled === "true" ? "Preencha os nomes para gravação na ordem escolhida." : "Preencha o campo de personalização para continuar.";
    document.querySelector("#engraving-text")?.focus();
    return;
  }
  if (nameCountEnabled && engravingNames.length !== selectedNameCount) {
    const panel = document.querySelector(".photo-personalization");
    if (panel) panel.open = true;
    personalizationMessage.textContent = `Informe ${selectedNameCount} ${selectedNameCount === 1 ? "nome" : "nomes"}, separados por vírgula e na ordem da gravação.`;
    document.querySelector("#engraving-text")?.focus();
    return;
  }
  if (button.dataset.personalizable === "true" && personalizationInput?.files?.length && !personalizationUpload) {
    personalizationMessage.textContent = "Aguarde a conclusão do envio da imagem."; return;
  }
  const selectedSize = button.dataset.size || "";
  const selectedFinish=button.dataset.selectedFinish||'';
  if(button.dataset.finishRequired==='true'&&!selectedFinish){const field=document.querySelector('#product-finish');field?.reportValidity();field?.focus();return;}
  const color=button.dataset.color||'';
  if(button.dataset.colorRequired==='true'&&!color){const field=document.querySelector('#product-color');field?.reportValidity();field?.focus();return;}
  const childrenModel=button.dataset.childrenModel||'';
  if(button.dataset.childrenModelRequired==='true'&&!childrenModel){personalizationMessage.textContent='Selecione o modelo de meninas e meninos.';document.querySelector('#children-model')?.focus();return;}
  const personalization = engravingText || personalizationUpload || selectedSize || childrenModel || color || selectedFinish ? {
    finish: selectedFinish || undefined,
    color: color || undefined,
    children_model: childrenModel || undefined,
    engraving_text: engravingText || undefined, name_count: nameCountEnabled ? selectedNameCount : undefined, image_upload_id: personalizationUpload?.id || undefined, image_name: personalizationUpload?.name || undefined, size: selectedSize || undefined,
  } : null;
  const cart = getCart();
  const personalizationKey = JSON.stringify(personalization || {});
  const existing = cart.find((item) => item.name === button.dataset.product && JSON.stringify(item.personalization || {}) === personalizationKey);
  if (existing) {
    existing.qty += qty;
    existing.product_id = Number(button.dataset.id) || existing.product_id || null;
    existing.variant_id = Number(button.dataset.variant) || existing.variant_id || null;
  }
  else cart.push({ name: button.dataset.product, price: Number(button.dataset.price) + (engravingText ? (Number(button.dataset.engravingTextPrice)||0)/100 : 0) + (personalizationUpload ? (Number(button.dataset.engravingImagePrice)||0)/100 : 0), image: button.dataset.image, qty,
    product_id: Number(button.dataset.id) || null, variant_id: Number(button.dataset.variant) || null, personalization });
  localStorage.removeItem("elegance-coupon");
  saveCart(cart);
  button.dataset.uiState='added';
  button.textContent = window.eleganceUi?.label('added_cart',"Adicionado à sacola ✓")||"Adicionado à sacola ✓";
  document.dispatchEvent(new CustomEvent('elegance:cart-added'));
  setTimeout(() => { delete button.dataset.uiState;button.textContent = window.eleganceUi?.label('add_cart',"Adicionar à sacola")||"Adicionar à sacola"; }, 1800);
});

if ("IntersectionObserver" in window) {
  const revealObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add("is-visible");
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.16 });
  document.querySelectorAll(".reveal-section, .reveal-story-part").forEach((section) => revealObserver.observe(section));
} else document.querySelectorAll(".reveal-section, .reveal-story-part").forEach((section) => section.classList.add("is-visible"));

function renderCart() {
  const container = document.querySelector("#cart-items");
  if (!container) return;
  const cart = getCart();
  const safe = value => String(value || "").replace(/[&<>\"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  container.innerHTML = cart.map((item, index) => `<article class="cart-item"><img src="${safe(item.image)}" alt="${safe(item.name)}"><div><h3>${safe(item.name)}</h3><p>Quantidade: ${Number(item.qty) || 1}</p>${item.personalization?.finish?`<p>Acabamento: ${safe(item.personalization.finish)}</p>`:""}${item.personalization?.color?`<p>Cor: ${safe(item.personalization.color)}</p>`:""}${item.personalization?.children_model?`<p>Modelo: ${safe(item.personalization.children_model)}</p>`:""}${item.personalization?.size?`<p class="cart-personalization"><b>Tamanho:</b> ${safe(item.personalization.size)}</p>`:""}${item.personalization?.engraving_text?`<p class="cart-personalization"><b>Gravação:</b> ${safe(item.personalization.engraving_text)}</p>`:""}${item.personalization?.image_name?`<p class="cart-personalization"><b>Foto:</b> ${safe(item.personalization.image_name)}</p>`:""}<button data-remove="${index}">Remover</button></div><strong>${money((Number(item.price) || 0) * (Number(item.qty) || 1))}</strong></article>`).join("");
  const subtotal = cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const subtotalCents = Math.round(subtotal * 100);
  const savedCoupon = JSON.parse(localStorage.getItem("elegance-coupon") || "null");
  const discountCents = savedCoupon?.subtotal_cents === subtotalCents ? Number(savedCoupon.discount_cents) || 0 : 0;
  document.querySelector("#cart-subtotal").textContent = money(subtotal);
  document.querySelector("#cart-total").textContent = money((subtotalCents - discountCents) / 100);
  const discountRow = document.querySelector(".coupon-discount");
  if (discountRow) { discountRow.hidden = !discountCents; document.querySelector("#cart-discount").textContent = `− ${money(discountCents / 100)}`; }
  const couponInput = document.querySelector("#cart-coupon"); if (couponInput && savedCoupon?.code) couponInput.value = savedCoupon.code;
  const clearButton = document.querySelector("#clear-cart"); if (clearButton) clearButton.hidden = !cart.length;
  document.querySelectorAll("[data-remove]").forEach((button) => button.addEventListener("click", () => {
    cart.splice(Number(button.dataset.remove), 1);
    localStorage.removeItem("elegance-coupon");
    saveCart(cart);
    renderCart();
  }));
}
renderCart();

document.querySelector("#clear-cart")?.addEventListener("click", () => {
  if (!confirm("Deseja esvaziar toda a sacola?")) return;
  if (!confirm("Confirme novamente: remover todos os produtos da sacola?")) return;
  localStorage.removeItem("elegance-cart");
  localStorage.removeItem("elegance-coupon");
  saveCart([]);
  renderCart();
});

async function recoverCartFromLink() {
  const token = new URLSearchParams(location.search).get("recuperar");
  if (!token || !document.querySelector("#cart-items")) return;
  const feedback = document.querySelector(".cart-recovery-message");
  try {
    if (feedback) feedback.textContent = "Recuperando seu carrinho…";
    const response = await fetch("/api/cart-recovery?token=" + encodeURIComponent(token));
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "Não foi possível recuperar o carrinho.");
    saveCart(result.cart);
    localStorage.removeItem("elegance-coupon");
    renderCart();
    history.replaceState({}, "", location.pathname);
    if (feedback) feedback.textContent = "Carrinho recuperado com sucesso.";
  } catch (error) {
    if (feedback) { feedback.textContent = error.message; feedback.classList.add("error"); }
  }
}
recoverCartFromLink();

document.querySelector("#cart-recovery-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const feedback = form.querySelector(".cart-recovery-message");
  const cart = getCart();
  feedback.classList.remove("error");
  if (!cart.length) { feedback.textContent = "Adicione uma joia antes de enviar o carrinho."; feedback.classList.add("error"); return; }
  button.disabled = true;
  button.textContent = "Enviando…";
  try {
    const response = await fetch("/api/cart-recovery", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: new FormData(form).get("phone"), cart }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "Não foi possível enviar o carrinho.");
    feedback.textContent = result.message;
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add("error");
  } finally {
    button.disabled = false;
    button.textContent = "Enviar meu carrinho";
  }
});

async function applyAutomaticFirstPurchaseCoupon(){
  const feedback=document.querySelector(".coupon-message"),cart=getCart();
  if(!feedback||!cart.length||localStorage.getItem("elegance-coupon"))return;
  try{
    const accountResponse=await fetch("/api/account",{credentials:"same-origin"});
    if(!accountResponse.ok)return;
    const account=await accountResponse.json();
    if(!account.first_purchase_eligible)return;
    const items=cart.map(item=>({product_id:Number(item.product_id),variant_id:Number(item.variant_id),quantity:Number(item.qty),personalization:item.personalization||undefined}));
    const response=await fetch("/api/coupons/validate",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify({code:"PRIMEIRAELEGANCE",items})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)return;
    localStorage.setItem("elegance-coupon",JSON.stringify({code:result.coupon.code,discount_cents:result.coupon.discount_cents,subtotal_cents:result.subtotal_cents}));
    feedback.textContent="Cupom de primeira compra aplicado automaticamente.";
    renderCart();
  }catch{}
}
applyAutomaticFirstPurchaseCoupon();

document.querySelector("#apply-coupon")?.addEventListener("click", async () => {
  const button = document.querySelector("#apply-coupon"), input = document.querySelector("#cart-coupon"), feedback = document.querySelector(".coupon-message");
  const code = input.value.trim().toUpperCase(), cart = getCart();
  if (!code) { feedback.textContent = "Digite o código do cupom."; return; }
  if(code.startsWith('ELG-')&&window.eleganceGiftCard){window.eleganceGiftCard.setCode(code);input.value='';feedback.textContent='Esse é um cartão-presente. O código foi colocado no campo correto logo abaixo.';return;}
  button.disabled = true; button.textContent = "Validando…"; feedback.textContent = "";
  try {
    const items = cart.map(item => ({ product_id:Number(item.product_id), variant_id:Number(item.variant_id), quantity:Number(item.qty), personalization:item.personalization || undefined }));
    const response = await fetch("/api/coupons/validate", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ code, items }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "Cupom inválido.");
    localStorage.setItem("elegance-coupon", JSON.stringify({ code:result.coupon.code, discount_cents:result.coupon.discount_cents, subtotal_cents:result.subtotal_cents }));
    feedback.textContent = result.coupon.requires_eligibility_check
      ? `Desconto previsto: ${money(result.coupon.discount_cents / 100)}. A primeira compra será confirmada com seus dados no pagamento.`
      : `Cupom aplicado: você economizou ${money(result.coupon.discount_cents / 100)}.`;
    renderCart();
  } catch (error) { localStorage.removeItem("elegance-coupon"); feedback.textContent = error.message; renderCart(); }
  finally { button.disabled = false; button.textContent = "Aplicar"; }
});

let checkoutStep = 1;
function updateCheckout() {
  document.querySelectorAll(".checkout-form>section").forEach((section) => {
    section.hidden = Number(section.dataset.step) !== checkoutStep;
  });
  document.querySelectorAll(".checkout-steps li").forEach((step, index) => {
    step.classList.toggle("active", index < checkoutStep);
  });
  const next = document.querySelector(".step-next");
  if (next) next.textContent = checkoutStep === 3 ? "Confirmar pedido" : "Continuar";
  document.querySelector(".checkout-actions")?.toggleAttribute("hidden", checkoutStep === 4);
}
window.eleganceCheckout = {
  get step() { return checkoutStep; },
  next() { checkoutStep = Math.min(4, checkoutStep + 1); updateCheckout(); },
  back() { checkoutStep = Math.max(1, checkoutStep - 1); updateCheckout(); },
};
updateCheckout();

const reviewForm = document.querySelector(".review-form");
const reviewPhoto = reviewForm?.querySelector("#review-photo");
const reviewPhotoPreview = reviewForm?.querySelector(".review-photo-preview");
let reviewPhotoUrl = "";
const siteReviewList = document.querySelector(".reviews .review-list");

function clearReviewPhoto() {
  if (reviewPhotoUrl) URL.revokeObjectURL(reviewPhotoUrl);
  reviewPhotoUrl = "";
  if (reviewPhoto) reviewPhoto.value = "";
  if (reviewPhotoPreview) {
    reviewPhotoPreview.hidden = true;
    reviewPhotoPreview.querySelector("img").removeAttribute("src");
  }
}

reviewPhoto?.addEventListener("change", () => {
  const file = reviewPhoto.files?.[0];
  const feedback = reviewForm.querySelector(".review-feedback");
  if (!file) return clearReviewPhoto();
  if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) {
    clearReviewPhoto();
    feedback.textContent = "Escolha uma imagem JPG, PNG ou WebP de até 10 MB.";
    return;
  }
  if (reviewPhotoUrl) URL.revokeObjectURL(reviewPhotoUrl);
  reviewPhotoUrl = URL.createObjectURL(file);
  reviewPhotoPreview.querySelector("img").src = reviewPhotoUrl;
  reviewPhotoPreview.hidden = false;
  feedback.textContent = "";
});

reviewPhotoPreview?.querySelector("button")?.addEventListener("click", clearReviewPhoto);

function renderSiteReviews(reviews) {
  if (!siteReviewList) return;
  siteReviewList.replaceChildren();
  reviews.forEach((review) => {
    const card = document.createElement("article"), stars = document.createElement("div"), quote = document.createElement("blockquote"), signature = document.createElement("small");
    card.className = "review-card"; stars.className = "review-stars"; stars.textContent = "★".repeat(review.rating) + "☆".repeat(5 - review.rating);
    quote.textContent = `“${review.comment}”`; signature.textContent = review.name;
    card.append(stars, quote);
    if (review.photo_url) { const image = document.createElement("img"); image.className = "review-card-photo"; image.src = review.photo_url; image.alt = `Foto enviada por ${review.name}`; image.loading = "lazy"; card.append(image); }
    card.append(signature); siteReviewList.append(card);
  });
}

async function loadSiteReviews() {
  if (!siteReviewList) return;
  const response = await fetch("/api/site-reviews");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Não foi possível carregar as avaliações.");
  if (data.reviews.length) renderSiteReviews(data.reviews);
}

reviewForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, feedback = form.querySelector(".review-feedback"), button = form.querySelector('[type="submit"]');
  const payload = new FormData();
  payload.set("name", form.querySelector("#review-name").value);
  payload.set("rating", form.querySelector("#review-rating").value.split(" ")[0]);
  payload.set("comment", form.querySelector("#review-message").value);
  if (reviewPhoto?.files?.[0]) payload.set("photo", reviewPhoto.files[0]);
  button.disabled = true; feedback.textContent = "Enviando avaliação...";
  try {
    const response = await fetch("/api/site-reviews", { method: "POST", body: payload });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || "Não foi possível salvar sua avaliação.");
    await loadSiteReviews();
    feedback.textContent = "Obrigada! Sua avaliação já está publicada.";
    form.reset(); clearReviewPhoto();
  } catch (error) { feedback.textContent = error.message; }
  finally { button.disabled = false; }
});

loadSiteReviews().catch(() => {});

const trackingForm = document.querySelector('.tracking-form');
if (trackingForm) {
  const input = trackingForm.querySelector('#tracking-code');
  const feedback = trackingForm.querySelector('.tracking-feedback');
  input.value = new URLSearchParams(window.location.search).get('codigo')?.slice(0, 30) || '';
  trackingForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const code = input.value.replace(/\s/g, '').toUpperCase();
    input.value = code;
    feedback.replaceChildren();
    if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code)) {
      feedback.textContent = 'Informe o código dos Correios com 2 letras, 9 números e 2 letras. Ex.: AB123456789BR.';
      return;
    }
    const link = document.createElement('a');
    link.href = 'https://rastreamento.correios.com.br/app/';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'button';
    link.textContent = 'Consultar nos Correios →';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'outline-button';
    copy.textContent = 'Copiar código';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(code); copy.textContent = 'Código copiado'; }
      catch { input.focus(); input.select(); copy.textContent = 'Selecione e copie o código acima'; }
    });
    feedback.append(document.createTextNode('Código: ' + code + '. Copie e cole na consulta oficial dos Correios. '), copy, link);
  });
}


document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-copy-coupon]');
  if (!button) return;
  const code = button.dataset.copyCoupon;
  try {
    await navigator.clipboard.writeText(code);
    button.innerHTML = 'CUPOM COPIADO: <strong>' + code + '</strong>';
    window.setTimeout(() => { button.innerHTML = 'CUPOM: <strong>' + code + '</strong>'; }, 2200);
  } catch {
    window.prompt('Copie o cupom:', code);
  }
});

function clearAccountGreeting(){document.querySelectorAll('.account-greeting').forEach(greeting=>greeting.remove());document.querySelectorAll('.account-link').forEach(link=>{link.classList.remove('logged-in');link.setAttribute('aria-label','Minha conta');});}
async function updateAccountLink(){clearAccountGreeting();try{const response=await fetch("/api/auth/me",{credentials:"same-origin",cache:'no-store'});if(!response.ok)return;const data=await response.json();if(!data.customer)return;const firstName=String(data.customer.name||'').trim().split(/\s+/)[0];document.querySelectorAll(".account-link").forEach(link=>{link.classList.add("logged-in");link.setAttribute("aria-label",`Minha conta — ${data.customer.name}`);if(!firstName)return;let greeting=link.parentElement?.querySelector('.account-greeting');if(!greeting){greeting=document.createElement('a');greeting.className='account-greeting';greeting.href='conta.html';Object.assign(greeting.style,{display:'inline-flex',alignItems:'center',width:'auto',minWidth:'0',height:'38px',padding:'0 4px',border:'0',borderRadius:'0',background:'transparent',color:'#d1b77f',fontSize:'12px',fontWeight:'600',whiteSpace:'nowrap'});link.parentElement?.insertBefore(greeting,link);}greeting.textContent=`Olá, ${firstName}!`;greeting.setAttribute('aria-label',`Abrir conta de ${data.customer.name}`);});}catch{clearAccountGreeting();}}
updateAccountLink();window.addEventListener('pageshow',updateAccountLink);
