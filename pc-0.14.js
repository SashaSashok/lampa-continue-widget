// Pop Corn — webOS, built-in HTML5 player, standard TorrServer streams
(function (w, d) {
    'use strict';
    var version = '0.14';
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
                notifyVersion(L, 'Pop Corn v' + version + ' не запущен. Отключите прежнюю версию.');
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
            if (L.Noty && L.Noty.show) L.Noty.show('Pop Corn ' + version + ' · ' + msg);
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
                if (!busy) { release(flow); chosen = null; pending = null; remember(o); }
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
                        if (job===busy && flow) stats(flow,data);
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
        var rows = '.modal .selector, .selectbox .selector, .torrent-serial.selector, .torrent-file.selector, .pc-episode';
        // Bind template data to its actual row without changing playlist order.
        hook(L.Template,'get',function (old) {
            return function (name,data) {
                var result = old.apply(this,arguments);
                if (/^torrent_file(_serial)?$/.test(name) && result && typeof result !== 'string') {
                    var node = result.nodeType ? result : result[0];
                    if (node && node.nodeType === 1) {
                        var obj = data || {}, f = obj.file || obj;
                        node.pcStream = stream(obj.url || f.url || '');
                        if (typeof f.path === 'string') node.pcPath = basename(f.path);
                        if (f.path && /^\d+$/.test(f.id)) node.pcIndex = +f.id;
                        $(node).addClass('pc-episode');
                    }
                }
                return result;
            };
        });
        function stem(str) {
            return clean(str).replace(/\.(mkv|avi|mp4|mov|ts|m4v|webm)$/i,'').replace(/[._\s]+/g,' ');
        }
        function episode(str) {
            var m = /(?:^|[^a-z0-9])s0*(\d+)[ ._-]*e0*(\d+)(?!\d)/i.exec(str);
            return m ? +m[1] + ':' + +m[2] : '';
        }
        function snapshot() {
            var list = [], names = [], sig = 0;
            $(rows).each(function () {
                if (!$(this).is(':visible')) return;
                var name = rowName(this);
                if (!name) return;
                list.push(this);
                names.push(name);
            });
            var joined = names.join('|');
            for (var i=0;i<joined.length;i++) sig = (sig*31+joined.charCodeAt(i))|0;
            return {list:list,names:names,sig:list.length+':'+sig};
        }
        function capture(el) {
            if ((!busy && (!lastSource || Date.now()-lastSource.at > 180000)) || !$(el).is(rows)) return;
            var view = snapshot(), pos = view.list.indexOf(el), name = view.names[pos];
            if (!name || name.length >= 300 || /https?:|magnet:|[?&]/i.test(name)) return;
            if (!el.pcStream && !$(el).is('.torrent-serial,.torrent-file,.pc-episode') && view.list.length < 2) return;
            chosen = {name:name,at:Date.now(),pos:pos,sig:view.sig};
            if (busy) { busy = null; release(flow); }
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
        // Only a one-click resume owns a transition and a return destination.
        var flow;
        function reveal(f) {
            if (!f || !f.layer) return;
            var layer = f.layer;
            f.layer = null;
            if (layer.parentNode) layer.parentNode.removeChild(layer);
        }
        function release(f) {
            if (!f || flow !== f) return;
            reveal(f,false);
            flow = null;
        }
        function backdrop(layer,movie) {
            var images = [];
            function add(url) {
                if (typeof url === 'string' && /^(https?:|blob:|\/\/|data:image\/)/i.test(url) && images.indexOf(url)<0) images.push(url);
            }
            var path = movie.backdrop_path;
            add(movie.background_image);
            add(movie.backdrop);
            add(path);
            if (path && path.charAt(0)==='/' && L.TMDB && L.TMDB.image) {
                try { add(L.TMDB.image('w1280'+path)); } catch (ignore) {}
            }
            if (d.querySelectorAll) {
                var nodes = d.querySelectorAll('.full-start-new__background, .full-start__background, .full-start-new__background img, .full-start__background img');
                for (var i=nodes.length-1;i>=0;i--) {
                    var n = nodes[i];
                    if (!n.offsetWidth) continue;
                    add(n.currentSrc || n.src);
                    var match = /^url\(["']?(.*?)["']?\)$/.exec(w.getComputedStyle(n).backgroundImage);
                    if (match) add(match[1]);
                }
            }
            if (!images.length) return;
            var pic = d.createElement('img');
            pic.style.cssText='position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .28s';
            pic.onload=function(){pic.style.opacity='0.68';};
            pic.onerror=function(){if(images.length) pic.src=images.shift();};
            layer.appendChild(pic);
            pic.src=images.shift();
        }
        function meter(f) {
            var track=d.createElement('div'), fill=d.createElement('div');
            track.style.cssText='position:absolute;left:5%;right:5%;bottom:5%;height:5px;padding:0;border:0;overflow:hidden;background:rgba(0,0,0,.15);z-index:2';
            fill.style.cssText='height:5px;width:0;padding:0;border:0;background:#fff;transition:width .25s linear';
            var style=d.createElement('style'), waiting=d.createElement('div');
            style.textContent='@keyframes pcWait14{from{transform:translate3d(-100%,0,0)}to{transform:translate3d(400%,0,0)}}@-webkit-keyframes pcWait14{from{-webkit-transform:translate3d(-100%,0,0)}to{-webkit-transform:translate3d(400%,0,0)}}';
            waiting.style.cssText='position:absolute;top:0;left:0;width:25%;height:5px;background:linear-gradient(90deg,rgba(255,255,255,0),#fff 38%,#fff 62%,rgba(255,255,255,0));will-change:transform;-webkit-animation:pcWait14 2.4s cubic-bezier(.3,0,.7,1) infinite;animation:pcWait14 2.4s cubic-bezier(.3,0,.7,1) infinite';
            f.waitingBar=waiting;
            track.appendChild(fill);
            track.appendChild(style);
            track.appendChild(waiting);
            f.layer.appendChild(track);
            f.fill=fill;
        }
        function progress(f,value) {
            if (!f || !f.layer || flow!==f || !isFinite(value)) return;
            if (value<=0 || value>100.01) return;
            f.waitingBar.style.display='none';
            f.percent=Math.min(100,value);
            f.fill.style.width=f.percent+'%';
        }
        function stats(f,data) {
            if (!f || !f.layer || flow!==f || !data) return;
            if (typeof data==='string') { try { data=JSON.parse(data); } catch(ignore){return;} }
            var list=[data,data.torrent_stats,data.stats,data.data,data.torrent,data.TorrentStats];
            for (var i=0;i<list.length;i++) {
                var x=list[i];
                if (!x || (x.hash && String(x.hash).toLowerCase()!==f.target.id.split(':')[0])) continue;
                var total=+(x.preload_size || x.PreloadSize || x.preloadSize);
                var got=x.preloaded_bytes;
                if (got==null) got=x.PreloadedBytes;
                if (got==null) got=x.preloadedBytes;
                if (total>0 && got!=null && isFinite(+got) && +got>=0) {
                    if (+got>0) f.lastStats=Date.now();
                    progress(f,Math.min(100,100*got/total));
                    return;
                }
            }
        }
        var cache=L.Torserver && L.Torserver.cache;
        hook(L.Torserver,'cache',function(old){
            return function(hash,done){
                var f=flow;
                if (f && f.layer && String(hash).toLowerCase()===f.target.id.split(':')[0] && typeof done==='function') {
                    arguments[1]=function(data){
                        stats(f,data);
                        return done.apply(this,arguments);
                    };
                }
                return old.apply(this,arguments);
            };
        });
        function pollCache(f) {
            if (!f.layer || flow!==f || typeof cache!=='function' || f.percent===100) return;
            function later(){if(f.layer && flow===f) w.setTimeout(function(){pollCache(f);},900);}
            if (f.lastStats && Date.now()-f.lastStats<800) return later();
            try {
                cache.call(L.Torserver,f.target.id.split(':')[0],function(data){stats(f,data);later();},later);
            } catch(ignore) {}
        }
        var rememberedLogos={};
        function logo(f,movie) {
            var tried=[], key=f.target.k;
            function add(url,rank) {
                if (typeof url!=='string' || !url || (f.rank||0)>=rank) return;
                if (/^\/(?!\/)/.test(url) && L.TMDB && L.TMDB.image) {
                    try { url=L.TMDB.image('w500'+url); } catch(ignore) {return;}
                }
                if (!/^(https?:|blob:|\/\/|data:image\/)/i.test(url) || tried.indexOf(url)>=0) return;
                tried.push(url);
                var img=d.createElement('img');
                img.onload=function(){
                    if (!f.layer || flow!==f || (f.rank||0)>=rank || img.naturalWidth<16 || img.naturalHeight<5) return;
                    img.style.cssText='position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:46vw;height:26vh;object-fit:contain;filter:drop-shadow(0 3px 12px rgba(0,0,0,.4))';
                    var prior=f.mark;
                    img.style.opacity='0';
                    img.style.transition='opacity .45s ease-out';
                    img.style.webkitTransition='opacity .45s ease-out';
                    f.mark=img; f.rank=rank;
                    f.layer.appendChild(img);
                    // Commit the transparent state before the transition starts, even for cached logos.
                    void img.offsetWidth;
                    img.style.opacity='1';
                    if (prior) {
                        prior.style.opacity='0';
                        w.setTimeout(function(){if(prior.parentNode) prior.parentNode.removeChild(prior);},480);
                    }
                    if (rank===5 && /^https?:/i.test(url)) rememberedLogos[key]=url;
                };
                img.src=url;
            }
            function read(selector,rank){
                if (!d.querySelectorAll) return;
                var nodes=d.querySelectorAll(selector);
                for (var i=nodes.length-1;i>=0;i--) {
                    var n=nodes[i];
                    add(n.currentSrc || n.src,rank);
                    if (n.getAttribute) add(n.getAttribute('data-src'),rank);
                    if (w.getComputedStyle) {
                        var style=w.getComputedStyle(n);
                        var m=/url\(["']?(.*?)["']?\)/.exec(style.backgroundImage || '');
                        if (m) add(m[1],rank);
                    }
                }
            }
            function scan() {
                if (!f.layer || flow!==f || f.rank===5) return;
                read('[class*="loading"] [class*="logo"],[class*="loading"] [class*="logo"] img,[class*="loading"][class*="logo"],[class*="loading"][class*="logo"] img,[class*="media-loading"] [class*="title"] img,[class*="media_loading"] [class*="title"] img',5);
                read('.modal [class*="logo"],.modal [class*="logo"] img,.full-start-new__title img,.full-start__title img,.full-start-new [class*="logo"] img,.full-start [class*="logo"] img',3);
                w.setTimeout(scan,180);
            }
            scan();
            add(rememberedLogos[key],4);
            add(movie.logo_path,3); add(movie.logo,3);
            if (movie.logo) add(movie.logo.file_path,3);
            var logos=movie.images && movie.images.logos || movie.logos || card.logos;
            if (Array.isArray(logos)) {
                ['ru','en',null].forEach(function(lang,i){
                    for (var j=0;j<logos.length;j++){
                        var x=logos[j];
                        if (x && (x.iso_639_1||null)===lang) {add(x.file_path || x,3-i);break;}
                    }
                });
            }
            function nativePercent(n) {
                if (!n || !n.style || /torrent-serial__progress|timeline|spinner/i.test(n.className||'')) return 0;
                var val=n.getAttribute && n.getAttribute('aria-valuenow');
                if (val!=null && val!=='') return 100*Number(val)/(Number(n.getAttribute('aria-valuemax'))||100);
                if (n.tagName==='PROGRESS' && n.max>0) return 100*n.value/n.max;
                var text=n.textContent || '';
                var match=text.length<180 && /(?:^|[^\d])([0-9]{1,3}(?:[.,]\d+)?)\s*%/.exec(text);
                if (match) return parseFloat(match[1].replace(',','.'));
                var scale=/scale(?:X)?\(\s*([\d.]+)/i.exec(n.style.transform || n.style.webkitTransform || '');
                if (scale) return 100*parseFloat(scale[1]);
                if (/^[0-9.]+%$/.test(n.style.width || '')) return parseFloat(n.style.width);
                if (/^[0-9.]+px$/.test(n.style.width || '') && n.parentNode && n.parentNode.clientWidth>0)
                    return 100*parseFloat(n.style.width)/n.parentNode.clientWidth;
                return 0;
            }
            function readMeter(){
                if (!f.layer || flow!==f || !d.querySelectorAll) return;
                if (!f.lastStats || Date.now()-f.lastStats>1800) {
                    var prefix='[class*="media-loading"],[class*="media_loading"],[class*="loading-media"],.loading,.modal';
                    var queries=[];
                    prefix.split(',').forEach(function(root){
                        ['progress','[aria-valuenow]','[class*="percent"]','[class*="progress"] [style]','[class*="bar"] [style]','[class*="preload"] [style]','[class*="cache"] [style]','[class*="buffer"]','[class*="progress"]','[class*="bar"]'].forEach(function(sel){queries.push(root+' '+sel);});
                    });
                    var meters=d.querySelectorAll(queries.join(',')+', [class*="loading"][class*="progress"], [class*="loading"][class*="percent"], [class*="loading"][class*="bar"]');
                    var full=false;
                    for (var j=0;j<meters.length;j++){
                        var n=meters[j];
                        if (n.offsetHeight===0 || (n.closest && n.closest('.torrent-serial,.torrent-file,.timeline'))) continue;
                        var value=nativePercent(n);
                        if (value>0 && value<100) {progress(f,value);full=false;break;}
                        if (value===100 && (n.tagName==='PROGRESS' || /100\s*%/.test(n.textContent||'') || (n.hasAttribute && n.hasAttribute('aria-valuenow')) || (f.percent>0 && !n.childElementCount))) full=true;
                    }
                    if (full) progress(f,100);
                }
                w.setTimeout(readMeter,250);
            }
            readMeter();
        }
        function begin(target) {
            release(flow);
            var f = flow = {target:target};
            if (d.body && d.createElement) {
                var layer = f.layer = d.createElement('div');
                layer.style.cssText='position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;background:#0c0e12;pointer-events:none;transition:opacity .28s ease-out';
                backdrop(layer,card.movie);
                meter(f);
                d.body.appendChild(layer);
                logo(f,card.movie);
                w.setTimeout(function () { if (!f.started) reveal(f,false); },30000);
            }
            return f;
        }
        function guard(f,v) {
            if (!f.layer || f.video) return;
            f.video=v;
            w.setTimeout(function () { reveal(f); },15000);
        }
        // Never gate the picture on completion of a seek or a timer.
        function playback(e) {
            var f=flow, v=e.target;
            if (!f || !f.layer || !v || v.tagName!=='VIDEO') return;
            var source=stream(v.currentSrc || v.src);
            if (v!==f.video && (!source || identity(source)!==f.target.id)) return;
            if (e.type==='timeupdate' && (v.paused || v.seeking || !(v.currentTime>0))) return;
            reveal(f);
        }

        d.addEventListener('play',function(e) {
            if (e.target.readyState>=2) playback(e);
        },true);
        d.addEventListener('loadstart',function (e) {
            var v=e.target, f=flow;
            if (!v || v.tagName!=='VIDEO' || !pending || !f || f.target!==pending) return;
            var src=stream(v.currentSrc || v.src);
            if (!src || identity(src)!==pending.id) return;
            guard(f,v);
            if (v.readyState===0) {
                try { v.currentTime=pending.time; } catch (ignore) {}
            }
        },true);
        d.addEventListener('error',function (e) {
            if (flow && flow.video===e.target) { pending=null; release(flow); }
        },true);
        function returning(f) {
            if (!f || !f.started || !f.row || f.closing || flow !== f) return;
            f.closing = true;
            var panel = f.row.closest && f.row.closest('.modal,.selectbox');
            var opacity = panel && panel.style.opacity;
            if (panel) panel.style.opacity = '0';
            function restore() {
                if (panel && panel.style.opacity === '0') panel.style.opacity = opacity;
            }
            w.setTimeout(restore,350);
            // Wait for Lampa to restore its controller before closing the original dialog.
            w.setTimeout(function () {
                if (flow !== f) return restore();
                var c = L.Controller, active = c && c.enabled && c.enabled();
                var same = current() === f.target.k && d.contains(f.row) &&
                    $(f.row).is(':visible') && $(f.row).is('.modal .selector, .selectbox .selector');
                if (!same || !active || !/^(modal|selectbox|select)$/.test(active.name)) {
                    restore();
                    f.closing = false;
                    return;
                }
                release(f);
                if (typeof active.back === 'function') active.back();
                else if (typeof c.back === 'function') c.back();
            },0);
        }
        hook(L.Controller,'toggle',function (old) {
            return function (name) {
                var result = old.apply(this,arguments), f = flow;
                if (f && f.started && /^(modal|selectbox|select)$/.test(name)) returning(f);
                return result;
            };
        });
        if (L.Player.listener && L.Player.listener.follow) {
            L.Player.listener.follow('destroy',function () {
                var f = flow;
                if (!f) return;
                if (pending===f.target) pending=null;
                if (!f.started) return release(f);
                reveal(f,false);
                returning(f);
                w.setTimeout(function () { if (flow === f && f.exiting) release(f); },1800);
                f.exiting = true;
            });
        }
        if (d.addEventListener) d.addEventListener('keydown',function (e) {
            if (!flow || !flow.layer || [8,27,461,10009].indexOf(e.keyCode)<0) return;
            reveal(flow,false);
            pending=null;
            if (!flow.started) { busy = pending = null; release(flow); }
        },true);
        function track(e) {
            if (e.type==='playing' || e.type==='timeupdate' || (e.type==='canplay' && e.target.paused===false)) playback(e);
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
                if (chosen && Date.now()-chosen.at < 90000) {
                    r.label = chosen.name; r.pos = chosen.pos; r.sig = chosen.sig;
                }
                else if (prev && identity(prev) === id) {
                    r.label = prev.label; r.pos = prev.pos; r.sig = prev.sig;
                }
                chosen = null;
                r.trackers = magnets[r.hash] || (prev && prev.hash === r.hash && prev.trackers) || '';
                r.server = serverSettings();
                session = {v:v,id:id,r:r,last:0};
            }
            r = session.r;
            var f = flow;
            if (f && f.target.id === id && r.k === f.target.k && (f.started || e.type !== 'pause')) {
                f.started = true;
                guard(f,v);
                f.exiting = false;
            } else if (f && e.type === 'loadedmetadata' && !f.started) release(f);
            if (pending && pending.id === id) {
                if (v.readyState < 1 || v.seeking) return;
                if (v.currentTime < pending.time-1 || (!pending.arrived && v.currentTime > pending.time+2)) {
                    if (pending.attempts++ < 4) {
                        try { v.currentTime = pending.time; } catch (err) {}
                        return;
                    }
                    reveal(f,false);
                } else {
                    pending.arrived = true;
                    if (f && f.layer && e.type!=='playing' && e.type!=='pause') return;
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
        ['loadedmetadata','loadeddata','canplay','playing','timeupdate','seeked','pause','ended'].forEach(function (name) {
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
            var transition = begin(target);
            function stop(msg) {
                if (busy !== ticket) return;
                busy = null;
                if (pending === target) pending = null;
                release(transition);
                if (msg) note(msg);
            }
            function inspect() {
                if (busy !== ticket) return;
                if (!d.contains(el) || current() !== r.k || serverSettings() !== r.server) return stop();
                var view = snapshot(), count = 0, byId = [], found = [], labels = [], episodes = [], saved = [];
                view.list.forEach(function (node,i) {
                    if (previous.indexOf(node) >= 0) return;
                    count++;
                    var name = view.names[i], file = ticket.file || '';
                    if (node.pcStream) {
                        if (identity(node.pcStream) === identity(r)) byId.push(node);
                        return;
                    }
                    if (typeof node.pcIndex === 'number') {
                        if (node.pcIndex === r.index) byId.push(node);
                        return;
                    }
                    if (file && (node.pcPath === file || stem(basename(name)) === stem(file))) found.push(node);
                    if (r.label && name === r.label) {
                        if (r.sig === view.sig && r.pos === i && view.list.length > 1) saved.push(node);
                        if (node.pcPath || $(node).is('.torrent-serial,.torrent-file,.pc-episode') || episode(name)) labels.push(node);
                    }
                    if (episode(file) && episode(file) === episode(name)) episodes.push(node);
                });
                var match = byId.length ? byId : found.length ? found : saved.length ? saved : labels.length ? labels : episodes;
                if (match.length === 1 && ticket.last === match[0]) {
                    busy = null;
                    transition.row = match[0];
                    w.setTimeout(function(){pollCache(transition);},600);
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

            try { L.Torrent.start(obj,movie); }
            catch (err) { return stop('N4 · Ошибка запуска раздачи'); }
            w.setTimeout(inspect,200);
            w.setTimeout(function () { if (pending === target) pending = null; },120000);
        }
        L.Listener.follow('full', function (e) {
            if (e.type !== 'complite' && e.type !== 'complete') return;
            var m = e.data && e.data.movie;
            if (!key(m)) return;
            card = {movie:m,k:key(m),logos:e.data.images && e.data.images.logos};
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
                if (!bypass && !this.lgResumeKey && (name === 'hover:enter' || name === 'click') && this.nodeType === 1) capture(this);
                if (bypass || !this.lgResumeKey || !card || this.lgResumeKey !== card.k) return;
                var r = find(card.k);
                if (!r || r.server !== serverSettings() || current() !== r.k || !/^[a-f0-9]{40}$/.test(r.hash) ||
                    !L.Torserver) return;
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (name === 'hover:long') {
                    release(flow);
                    busy = pending = null;
                    manualUntil = Date.now() + 700;
                    normal(this,'hover:enter');
                } else if (Date.now() >= manualUntil) resume(this,name,r);
                return false;
            };
        });
        w.lgTorrentResumeVersion = version;
        notifyVersion(L, 'Pop Corn v' + version + ' загружен');
    }
    if (w.Lampa && w.Lampa.Listener && w.Lampa.Player) init();
    else {
        var timer = setInterval(function () {
            if (w.Lampa && w.Lampa.Player) { clearInterval(timer); init(); }
        }, 500);
    }
})(window, document);
