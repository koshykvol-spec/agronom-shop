// «Новинки каталогу» на головній: горизонтальна стрічка карток з /api/catalog-news.
// Окремий файл (без залежності від app.js): будь-яка помилка або порожня відповідь — блок лишається схованим.
// Дані: товари, створені імпортом 1С за останні дні (products.added_at); див. functions/api/catalog-news.js.
(function () {
    var box = document.getElementById('catalog-news');
    if (!box) return;
    var row = box.querySelector('.news-row');
    if (!row) return;

    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    // та сама логіка, що thumbUrl() в app.js: мініатюра з /thumb, зовнішні URL лишаємо як є
    function thumb(img) {
        if (!img) return img;
        if (/^https?:/i.test(img) || img.indexOf('/thumb/') === 0) return img;
        return '/thumb/' + img.replace(/^\/+/, '');
    }
    function isWeight(p) {
        var n = String(p.n || '').toLowerCase();
        return p.c === 'НАСІННЯ ВАГОВЕ' || n.indexOf(', кг') !== -1 || n.indexOf(', 1 кг') !== -1 || n.indexOf(' ваговий') !== -1 || /,кг$/.test(n);
    }
    function price(p) {
        var base = Number(p.p) || 0;
        var unit = isWeight(p) ? ' <small>/кг</small>' : '';
        if (typeof p.sale === 'number' && p.sale > 0 && p.sale < base) {
            return '<span style="text-decoration:line-through;color:#767676;font-size:.8rem;font-weight:400;">' + base.toFixed(2) + '</span> ' +
                   '<span style="color:#c0392b;">' + p.sale.toFixed(2) + ' грн</span>' + unit;
        }
        return base.toFixed(2) + ' грн' + unit;
    }
    function card(p, idx) {
        var href = '/p/' + encodeURIComponent(p.slug);
        var eager = idx < 3;
        return '<div class="card news-card">' +
            '<a class="card-img-wrap" href="' + href + '">' +
                '<span class="news-badge">Новинка</span>' +
                '<img class="card-img" src="' + esc(thumb(p.img)) + '" alt="' + esc(p.n) + '" loading="' + (eager ? 'eager' : 'lazy') + '" decoding="async" width="160" height="120">' +
            '</a>' +
            '<a href="' + href + '" style="text-decoration:none;color:inherit;"><h3>' + esc(p.n) + '</h3></a>' +
            '<div class="price">' + price(p) + '</div>' +
            '<a class="btn news-btn" href="' + href + '">Детальніше →</a>' +
        '</div>';
    }

    // зламане фото → той самий плейсхолдер, що й у каталозі (error не спливає, тому capture)
    row.addEventListener('error', function (e) {
        var t = e.target;
        if (t && t.tagName === 'IMG') {
            t.outerHTML = '<div class="card-img-placeholder">🛒</div>';   // бейдж «Новинка» лишається
        }
    }, true);

    // під час пошуку блок не потрібен — каталог нижче й так показує результати
    var search = document.getElementById('search');
    if (search) {
        search.addEventListener('input', function () {
            box.hidden = !!search.value.trim() || !row.children.length;
        });
    }

    fetch('/api/catalog-news')
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (list) {
            if (!Array.isArray(list) || !list.length) return;
            row.innerHTML = list.map(card).join('');
            box.hidden = !!(search && search.value.trim());
        })
        .catch(function () { /* без новинок — блок лишається схованим */ });
})();
