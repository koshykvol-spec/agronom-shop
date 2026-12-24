// santa.js — святковий Санта: клік по ньому показує привітання з Різдвом і Новим роком.
// Підключення: <script defer src="/santa.js" data-shop="Агроном" data-wish="гарного врожаю"></script>
// Показується до 20 січня (за київським часом достатньо UTC-дати), закривається хрестиком до кінця сесії.
(function () {
  'use strict';
  var d = new Date(), m = d.getUTCMonth(), day = d.getUTCDate();
  if (!((m === 10 && day >= 25) || m === 11 || (m === 0 && day <= 20))) return;
  try { if (sessionStorage.getItem('santa-closed') === '1') return; } catch (e) {}

  var s = document.currentScript || {};
  var attr = function (n, def) { return (s.getAttribute && s.getAttribute(n)) || def; };
  var shop = attr('data-shop', 'наш магазин');
  var wish = attr('data-wish', 'добра, тепла й затишку');
  var msgs = [
    '🎄 З Різдвом Христовим!',
    '🎆 З Новим роком! Бажаємо ' + wish + '!',
    '🎁 Дякуємо, що обираєте ' + shop + '. Мирного неба й світлих свят!'
  ];
  var i = 0;

  var css = '' +
    '#santa{position:fixed;left:14px;bottom:14px;z-index:9000;font-family:inherit}' +
    '@media(max-width:760px){#santa{bottom:76px}}' +
    '#santa .s-btn{width:64px;height:64px;padding:0;border:0;background:none;cursor:pointer;display:block;filter:drop-shadow(0 3px 6px rgba(0,0,0,.3));animation:s-bob 2.6s ease-in-out infinite}' +
    '#santa .s-btn:focus-visible{outline:3px solid #ffd27a;border-radius:50%}' +
    '#santa .s-x{position:absolute;top:-8px;left:-8px;width:22px;height:22px;border-radius:50%;border:0;background:#fff;color:#555;font-size:14px;line-height:22px;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.3);padding:0}' +
    '#santa .s-bubble{position:absolute;left:0;bottom:74px;width:230px;background:#fff;color:#222;border-radius:14px;padding:12px 14px;font-weight:700;font-size:.92rem;line-height:1.35;box-shadow:0 4px 18px rgba(0,0,0,.25);display:none}' +
    '#santa .s-bubble:after{content:"";position:absolute;left:24px;bottom:-8px;border:8px solid transparent;border-top-color:#fff;border-bottom:0}' +
    '#santa.open .s-bubble{display:block;animation:s-pop .25s ease-out}' +
    '.s-flake{position:fixed;top:-20px;z-index:8999;pointer-events:none;animation:s-fall linear forwards}' +
    '@keyframes s-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}' +
    '@keyframes s-pop{from{transform:scale(.85);opacity:0}to{transform:scale(1);opacity:1}}' +
    '@keyframes s-fall{to{transform:translateY(105vh) rotate(180deg)}}' +
    '@media(prefers-reduced-motion:reduce){#santa .s-btn{animation:none}.s-flake{display:none}}';

  var svg = '<svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">' +
    '<circle cx="32" cy="35" r="17" fill="#f2c6a0"/>' +
    '<path d="M13 40c0 17 9 22 19 22s19-5 19-22c-4 6-10 8-19 8s-15-2-19-8z" fill="#fff" stroke="#d6d6d6" stroke-width="1"/>' +
    '<circle cx="25" cy="38" r="2.1" fill="#2b2b2b"/><circle cx="39" cy="38" r="2.1" fill="#2b2b2b"/>' +
    '<circle cx="21" cy="43" r="3" fill="#f08a7e" opacity=".65"/><circle cx="43" cy="43" r="3" fill="#f08a7e" opacity=".65"/>' +
    '<ellipse cx="32" cy="43" rx="3" ry="2.4" fill="#e9a58c"/>' +
    '<ellipse cx="32" cy="48" rx="8" ry="3.6" fill="#fff" stroke="#d6d6d6" stroke-width="1"/>' +
    '<path d="M13 28C13 13 22 6 34 6c6 0 10 2 13 6 3 4 4 10 4 16z" fill="#d8262c"/>' +
    '<rect x="10" y="24" width="44" height="9" rx="4.5" fill="#fff" stroke="#d6d6d6" stroke-width="1"/>' +
    '<circle cx="49" cy="11" r="5" fill="#fff" stroke="#d6d6d6" stroke-width="1"/></svg>';

  var box = document.createElement('div');
  box.id = 'santa';
  box.innerHTML =
    '<style>' + css + '</style>' +
    '<div class="s-bubble" role="status" aria-live="polite"></div>' +
    '<button type="button" class="s-btn" aria-label="Санта вітає зі святами — натисніть">' + svg + '</button>' +
    '<button type="button" class="s-x" aria-label="Сховати Санту">×</button>';

  function snow() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var f = ['❄️', '✨', '🎄'];
    for (var k = 0; k < 14; k++) {
      var e = document.createElement('div');
      e.className = 's-flake';
      e.textContent = f[k % f.length];
      e.style.left = Math.round(Math.random() * 96) + 'vw';
      e.style.fontSize = (14 + Math.round(Math.random() * 14)) + 'px';
      e.style.animationDuration = (3 + Math.random() * 3).toFixed(1) + 's';
      e.style.animationDelay = (Math.random() * 1.2).toFixed(1) + 's';
      document.body.appendChild(e);
      (function (el) { setTimeout(function () { el.remove(); }, 8000); })(e);
    }
  }

  function mount() {
    document.body.appendChild(box);
    var bubble = box.querySelector('.s-bubble');
    box.querySelector('.s-btn').addEventListener('click', function () {
      bubble.textContent = msgs[i % msgs.length];
      i++;
      box.classList.add('open');
      snow();
      clearTimeout(box._t);
      box._t = setTimeout(function () { box.classList.remove('open'); }, 6000);
    });
    box.querySelector('.s-x').addEventListener('click', function () {
      try { sessionStorage.setItem('santa-closed', '1'); } catch (e) {}
      box.remove();
    });
  }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
