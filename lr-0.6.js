// Lampa Resume — webOS, built-in HTML5 player, standard TorrServer streams
(function (w, d) {
    'use strict';
    var version = '0.6';
    function notifyVersion(L, text) {
        var shown = false;
        function show() {
            if (shown || !L.Noty || !L.Noty.show) return;
            shown = true;
            L.Noty.show(text);
        }
        if (w.appready) show();
        else {
            L.Listener.follow('app', function (e) { if (e.type === 'ready') show(); });
            w.setTimeout(show, 4500);
        }
    }
    function init() {
        var L = w.Lampa, $ = w.jQuery || w.$;
        if (!L || !L.Listener || !L.Player || !$ || !$.event) return;
        if (w.lgTorrentResume) {
            if (w.lgTorrentResumeVersion !== version)
                notifyVersion(L, 'Lampa Resume v' + version + ' не запущен. Отключите прежнюю версию.');
            return;
        }
        w.lgTorrentResume = true;
        var storage = 'lg_resume_v2', card, session, pending, bypass, manualUntil = 0;
        function key(m) {
            return m && m.id ? [m.source || '', m.first_air_date || m.original_name || m.media_type === 'tv' ? 'tv' : 'movie', m.id].join('|') : '';
        }
        function records() {
            try { return JSON.parse(w.localStorage.getItem(storage) || '[]'); }
            catch (e) { return []; }
        }
        function find(k) {
            var a = records();
            for (var i = 0; i < a.length; i++) if (a[i].k === k) return a[i];
        }
        function save(r) {
            try {
                var a = records().filter(function (x) { return x.k !== r.k; });
                if (r.time > 0) a.unshift(r);
                w.localStorage.setItem(storage, JSON.stringify(a.slice(0, 100)));
            } catch (e) {}
        }
        function stream(url) {
            var m = /^https?:\/\/[^?#]+?\/stream\/([^?#]*)\?([^#]+)/i.exec(url || '');
            if (!m) return;
            var h = /(?:^|&)link=([a-f0-9]{40})(?:&|$)/i.exec(m[2]);
            var i = /(?:^|&)index=(\d+)(?:&|$)/.exec(m[2]);
            if (h && i) return {hash:h[1].toLowerCase(),index:+i[1],file:basename(m[1])};
        }
        // Keep only public tracker endpoints, never account URLs or query strings.
        var magnets = {};
        var sources = {}, lastSource, chosen, busy;
        function note(msg) {
            if (L.Noty && L.Noty.show) L.Noty.show('LR 0.6 · ' + msg);
        }
        function clean(str) {
            return String(str || '').replace(/\s+/g,' ').trim().toLowerCase();
        }
        function basename(path) {
            try { path = decodeURIComponent(path); } catch (ignore) {}
            return clean(path.split('/').pop());
        }
        function remember(o) {
            var obj = o && (o.object || o);
            var uri = obj && (obj.MagnetUri || obj.Link || obj.link);
            if (typeof uri !== 'string' || !/^(magnet:\?|https?:\/\/)/i.test(uri)) return;
            var match = /[?&]xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(uri);
            lastSource = {uri:uri,at:Date.now(),server:serverSettings()};
            if (match) {
                var hash = match[1].toLowerCase();
                sources[hash] = lastSource;
                magnets[hash] = publicTrackers(uri);
            }
            return lastSource;
        }
        // Keep original torrent links only in memory. Associate links with confirmed hashes.
        function hook(api,name,wrap) {
            if (!api || typeof api[name] !== 'function') return;
            var old = api[name];
            try { api[name] = wrap(old); } catch (ignore) {}
        }
        hook(L.Torrent,'start',function (old) {
            return function (o) {
                if (!busy) { chosen = null; pending = null; remember(o); }
                return old.apply(this,arguments);
            };
        });
        hook(L.Torserver,'hash',function (old) {
            return function (o,done) {
                var source = remember(o);
                if (source && typeof done === 'function') {
                    arguments[1] = function (data) {
                        var hash = String(data && data.hash || data || '').toLowerCase();
                        if (/^[a-f0-9]{40}$/.test(hash)) {
                            sources[hash] = source;
                            magnets[hash] = publicTrackers(source.uri);
                        }
                        return done.apply(this,arguments);
                    };
                }
                return old.apply(this,arguments);
            };
        });
        hook(L.Torserver,'files',function (old) {
            return function (hash,done) {
                var job = busy;
                if (job && job.hash === String(hash).toLowerCase() && typeof done === 'function') {
                    arguments[1] = function (data) {
                        var files = data && (data.file_stats || data);
                        if (busy === job && Array.isArray(files)) files.forEach(function (f) {
                            if (f && +f.id === job.index && typeof f.path === 'string') job.file = basename(f.path);
                        });
                        return done.apply(this,arguments);
                    };
                }
                return old.apply(this,arguments);
            };
        });
        function rowName(el) {
            var title = el.querySelector('[class*="__title"],[class*="__name"]');
            return clean((title || el).textContent);
        }
        var rows = '.modal .selector, .selectbox .selector';
        function capture(el) {
            if (!lastSource || Date.now()-lastSource.at > 180000 || !$(el).is(rows)) return;
            var name = rowName(el);
            if (name && name.length < 300 && !/https?:|magnet:|[?&]/i.test(name))
                chosen = {name:name,at:Date.now()};
        }
        function publicTrackers(uri) {
            var out = [];
            String(uri || '').split('&').forEach(function (part) {
                if (part.slice(0,3) !== 'tr=' || out.length >= 12) return;
                try {
                    var tr = decodeURIComponent(part.slice(3));
                    if (/^(udp|https?):\/\/[a-z0-9.-]+(:\d+)?(\/announce)?\/?$/i.test(tr))
                        out.push('&tr=' + encodeURIComponent(tr));
                } catch (ignore) {}
            });
            return out.join('');
        }
        function identity(r) {
            return r.hash + ':' + r.index;
        }
        function serverSettings() {
            if (!L.Storage) return '';
            var str = ['torrserver_url','torrserver_url_two','torrserver_use_link'].map(function (k) {
                return L.Storage.get(k,'');
            }).join('|'), h = 0;
            for (var i = 0; i < str.length; i++) h = ((h * 31) + str.charCodeAt(i)) | 0;
            return h;
        }
        function current() {
            var a = L.Activity.active();
            if (!a || !/^(full|torrents)$/.test(a.component)) return '';
            if (a.component === 'full' && card) return card.k;
            var m = a.movie || a.card;
            if (card && (!m || !m.id || m.id === card.movie.id)) return card.k;
            return key(m);
        }
        function track(e) {
            var v = e.target;
            if (!v || v.tagName !== 'VIDEO') return;
            var r = stream(v.currentSrc || v.src);
            if (!r) return;
            var id = identity(r), k;
            if (!session || session.v !== v || session.id !== id || e.type === 'loadedmetadata') {
                k = pending && pending.id === id ? pending.k : current();
                if (!k && session && session.r.hash === r.hash) k = session.r.k;
                if (!k) return;
                r.k = k;
                var prev = find(k);
                if (busy) busy = null;
                if (pending && pending.id !== id) pending = null;
                if (chosen && Date.now()-chosen.at < 90000) r.label = chosen.name;
                else if (prev && identity(prev) === id) r.label = prev.label;
                chosen = null;
                r.trackers = magnets[r.hash] || (prev && prev.hash === r.hash && prev.trackers) || '';
                r.server = serverSettings();
                session = {v:v,id:id,r:r,last:0};
            }
            r = session.r;
            if (pending && pending.id === id) {
                if (v.readyState < 1) return;
                if (Math.abs(v.currentTime - pending.time) > 2) {
                    if (pending.attempts++ < 4) {
                        try { v.currentTime = pending.time; } catch (err) {}
                        return;
                    }
                    if (v.seeking) return;
                }
                pending = null;
            }
            if (e.type === 'ended') { r.time = 0; save(r); session = null; return; }
            if (v.seeking || !(v.currentTime > 0) || e.type === 'loadedmetadata') return;
            if (e.type === 'timeupdate' && Date.now() - session.last < 4000) return;
            session.last = Date.now();
            r.time = Math.floor(v.currentTime);
            if (r.time) save(r);
        }
        ['loadedmetadata','playing','timeupdate','seeked','pause','ended'].forEach(function (name) {
            d.addEventListener(name, track, true);
        });
        function normal(el, event) {
            bypass = true;
            try { $(el).trigger(event); } finally { bypass = false; }
        }
        function resume(el,event,r) {
            if (busy) return;
            if (!L.Torrent || typeof L.Torrent.start !== 'function') {
                note('N1 · Нет штатного запуска Torrent.start');
                return normal(el,event);
            }
            var movie = card.movie, title = movie.title || movie.name || '';
            var src = sources[r.hash];
            var original = src && src.server === serverSettings() && src.uri;
            var uri = original || 'magnet:?xt=urn:btih:' + r.hash + publicTrackers(r.trackers);
            var obj = {Title:title,title:title,Link:uri,MagnetUri:/^magnet:/i.test(uri) ? uri : '',InfoHash:r.hash};
            var ticket = busy = {hash:r.hash,index:r.index,file:r.file}, start = Date.now(), previous = $(rows).toArray();
            var target = pending = {id:identity(r),k:r.k,time:r.time,attempts:0};
            function stop(msg) {
                if (busy !== ticket) return;
                busy = null;
                if (pending === target) pending = null;
                if (msg) note(msg);
            }
            function inspect() {
                if (busy !== ticket) return;
                if (!d.contains(el) || current() !== r.k || serverSettings() !== r.server) return stop();
                var found = [], labels = [], count = 0;
                $(rows).each(function () {
                    if (previous.indexOf(this) >= 0 || !$(this).is(':visible')) return;
                    var name = rowName(this);
                    if (!name) return;
                    count++;
                    if (ticket.file && (name === ticket.file || basename(name) === ticket.file)) found.push(this);
                    if (r.label && name === r.label && /s[0-9]+e[0-9]+|серия|эпизод|\.(mkv|avi|mp4|mov|webm)$/i.test(name)) labels.push(this);
                });
                var match = found.length ? found : labels;
                if (match.length === 1 && ticket.last === match[0]) {
                    busy = null;
                    $(match[0]).trigger('hover:enter');
                    return;
                }
                ticket.last = match.length === 1 ? match[0] : null;
                var elapsed = Date.now()-start;
                if (count && !ticket.first) ticket.first = Date.now();
                if (count && Date.now()-ticket.first > 2500)
                    return stop('N3 · Выберите серию вручную для запоминания');
                if (elapsed > 18000) return stop('N2 · Нет списка файлов. Проверьте окно TorrServer');
                w.setTimeout(inspect,200);
            }
            note(original ? 'Открываем исходную раздачу' : 'Восстанавливаем по хешу');
            try { L.Torrent.start(obj,movie); }
            catch (err) { return stop('N4 · Ошибка запуска раздачи'); }
            w.setTimeout(inspect,200);
            w.setTimeout(function () { if (pending === target) pending = null; },120000);
        }
        L.Listener.follow('full', function (e) {
            if (e.type !== 'complite' && e.type !== 'complete') return;
            var m = e.data && e.data.movie;
            if (!key(m)) return;
            card = {movie:m,k:key(m)};
            var root = $(e.object.activity.render());
            var buttons = root.find('.full-start__button, .full-start-new__button, .view--torrent, .view--play');
            var exact = buttons.filter(function () { return $.trim($(this).text()).toLowerCase() === 'смотреть'; });
            (exact.length ? exact : buttons.filter('.view--torrent')).each(function () {
                if (!this.lgResumeKey) $(this).on('hover:long.lgResume hover:enter.lgResume', function () {});
                this.lgResumeKey = key(m);
            });
        });
        ['hover:enter','hover:long','click'].forEach(function (name) {
            var hook = $.event.special[name] || ($.event.special[name] = {});
            var old = hook.preDispatch;
            hook.preDispatch = function (ev) {
                if (old && old.apply(this, arguments) === false) return false;
                if (!busy && !bypass && !this.lgResumeKey && (name === 'hover:enter' || name === 'click') && this.nodeType === 1) capture(this);
                if (bypass || !this.lgResumeKey || !card || this.lgResumeKey !== card.k) return;
                var r = find(card.k);
                if (!r || r.server !== serverSettings() || current() !== r.k || !/^[a-f0-9]{40}$/.test(r.hash) ||
                    !L.Torserver) return;
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (name === 'hover:long') {
                    busy = pending = null;
                    manualUntil = Date.now() + 700;
                    normal(this,'hover:enter');
                } else if (Date.now() >= manualUntil) resume(this,name,r);
                return false;
            };
        });
        w.lgTorrentResumeVersion = version;
        notifyVersion(L, 'Lampa Resume v' + version + ' загружен');
    }
    if (w.Lampa && w.Lampa.Listener && w.Lampa.Player) init();
    else {
        var timer = setInterval(function () {
            if (w.Lampa && w.Lampa.Player) { clearInterval(timer); init(); }
        }, 500);
    }
})(window, document);
