zeeschuimer.register_module(
    'YouTube Shorts (posts)',
    'youtube.com',
    function (response, source_platform_url, source_url) {
        let domain = source_platform_url.split("/")[2].toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
        if (!domain.endsWith('youtube.com')) {
            return [];
        }

        if (!response) {
            return [];
        }

        const INITIAL_PLAYER_RE = /(?:var\s+ytInitialPlayerResponse\s*=|ytInitialPlayerResponse"\]\s*=)\s*(?=\{)/;
        const INITIAL_DATA_RE = /(?:var\s+ytInitialData\s*=|ytInitialData"\]\s*=)\s*(?=\{)/;

        const url = typeof source_url === 'string' ? source_url : '';
        const is_player       = url.indexOf('/youtubei/v1/player') >= 0;
        const is_sequence     = url.indexOf('/youtubei/v1/reel/reel_watch_sequence') >= 0;
        const is_browse       = url.indexOf('/youtubei/v1/browse') >= 0;
        const is_search       = url.indexOf('/youtubei/v1/search') >= 0;
        const is_reel_watch   = url.indexOf('/youtubei/v1/reel/reel_item_watch') >= 0;
        const is_youtubei     = url.indexOf('/youtubei/v1/') >= 0;

        if (is_reel_watch) {
            return [];
        }

        if (is_youtubei && !is_player && !is_sequence && !is_browse && !is_search) {
            return [];
        }

        let records = [];

        if (is_youtubei) {
            let data;
            try {
                data = JSON.parse(response);
            } catch (e) {
                return [];
            }
            if (is_player)     records.push(...from_player_response(data, 'youtubei_player'));
            if (is_sequence)   records.push(...from_reel_watch_sequence(data));
            if (is_browse)     records.push(...walk_for_short_items(data, 'youtubei_browse'));
            if (is_search)     records.push(...walk_for_short_items(data, 'youtubei_search'));
            return records;
        }

        // Not a /youtubei/v1/* call. Treat as potential HTML document load.
        if (typeof response !== 'string' || response.indexOf('<html') < 0) {
            return [];
        }

        const player_json = extract_inline_json(response, INITIAL_PLAYER_RE);
        if (player_json) {
            try {
                records.push(...from_player_response(JSON.parse(player_json), 'html_ytInitialPlayerResponse'));
            } catch (e) {}
        }

        const data_json = extract_inline_json(response, INITIAL_DATA_RE);
        if (data_json) {
            try {
                const initial_data = JSON.parse(data_json);
                records.push(...walk_for_short_items(initial_data, 'html_ytInitialData'));
                records.push(...from_reel_watch_sequence(initial_data));
            } catch (e) {}
        }

        return records;

        // ---- helpers ----

        function extract_inline_json(html, start_marker_re) {
            const m = html.match(start_marker_re);
            if (!m) return null;
            const start_idx = m.index + m[0].length;
            if (html[start_idx] !== '{') return null;
            let depth = 0;
            let in_string = false;
            let escape = false;
            for (let i = start_idx; i < html.length; i++) {
                const ch = html[i];
                if (in_string) {
                    if (escape) { escape = false; continue; }
                    if (ch === '\\') { escape = true; continue; }
                    if (ch === '"') { in_string = false; }
                    continue;
                }
                if (ch === '"') { in_string = true; continue; }
                if (ch === '{') { depth++; continue; }
                if (ch === '}') {
                    depth--;
                    if (depth === 0) return html.slice(start_idx, i + 1);
                }
            }
            return null;
        }

        function from_player_response(data, src_kind) {
            if (!data || typeof data !== 'object') return [];
            const vd = data.videoDetails || {};
            const mf = (data.microformat && data.microformat.playerMicroformatRenderer) || {};
            const ps = data.playabilityStatus || {};
            const video_id = vd.videoId || null;
            if (!video_id) return [];
            const is_short =
                mf.isShortsEligible === true ||
                (typeof vd.lengthSeconds === 'string' && parseInt(vd.lengthSeconds) > 0 && parseInt(vd.lengthSeconds) <= 180);
            if (!is_short) return [];
            return [make_short_record({
                videoId: video_id,
                source_renderer: 'playerResponse',
                source_url_type: src_kind,
                title: vd.title || null,
                shortDescription: vd.shortDescription || null,
                author: vd.author || null,
                channelId: vd.channelId || null,
                viewCount: mf.viewCount || null,
                lengthSeconds: vd.lengthSeconds || null,
                publishDate: mf.publishDate || null,
                playabilityStatus: ps.status || null,
                thumbnailUrl: pick_thumbnail(vd.thumbnail) || pick_thumbnail(mf.thumbnail),
                isShortsEligible: mf.isShortsEligible === true,
                raw: data
            })];
        }

        function from_reel_watch_sequence(data) {
            if (!data || typeof data !== 'object') return [];
            const entries = Array.isArray(data.entries) ? data.entries : null;
            if (!entries) return [];
            const out = [];
            for (let i = 0; i < entries.length; i++) {
                const rwe = entries[i] && entries[i].command && entries[i].command.reelWatchEndpoint;
                if (!rwe || !rwe.videoId) continue;
                const prefetch = rwe.unserializedPrefetchData;
                const pr = prefetch && prefetch.playerResponse;
                if (pr) {
                    const built = from_player_response(pr, 'reel_watch_sequence_prefetch');
                    if (built.length) {
                        built[0].feed_position = i;
                        built[0].source_renderer = 'reelWatchSequence';
                        out.push(built[0]);
                        continue;
                    }
                }
                out.push(make_short_record({
                    videoId: rwe.videoId,
                    source_renderer: 'reelWatchSequence',
                    source_url_type: 'reel_watch_sequence',
                    feed_position: i,
                    raw: rwe
                }));
            }
            return out;
        }

        function walk_for_short_items(data, src_kind) {
            const out = [];
            for (const hit of traverse_data(data, function (item, property) {
                if (property === 'shortsLockupViewModel') return { kind: 'shortsLockup', node: item };
                if (property === 'videoRenderer' && item && item.navigationEndpoint && item.navigationEndpoint.reelWatchEndpoint) {
                    return { kind: 'videoRendererShort', node: item };
                }
                return null;
            })) {
                if (hit.kind === 'shortsLockup') {
                    const r = record_from_shorts_lockup(hit.node, src_kind);
                    if (r) out.push(r);
                } else if (hit.kind === 'videoRendererShort') {
                    const r = record_from_video_renderer(hit.node, src_kind);
                    if (r) out.push(r);
                }
            }
            return out;
        }

        function record_from_shorts_lockup(node, src_kind) {
            if (!node || typeof node !== 'object') return null;
            const vid = node.onTap && node.onTap.innertubeCommand && node.onTap.innertubeCommand.reelWatchEndpoint && node.onTap.innertubeCommand.reelWatchEndpoint.videoId;
            if (!vid) return null;
            return make_short_record({
                videoId: vid,
                source_renderer: 'shortsLockupViewModel',
                source_url_type: src_kind,
                accessibilityText: node.accessibilityText || null,
                entityId: node.entityId || null,
                thumbnailUrl: pick_first_url_in(node),
                raw: node
            });
        }

        function record_from_video_renderer(node, src_kind) {
            const rwe = node.navigationEndpoint.reelWatchEndpoint;
            const vid = rwe && rwe.videoId;
            if (!vid) return null;
            const title_runs = node.title && (node.title.runs || (node.title.simpleText ? [{ text: node.title.simpleText }] : null));
            const title = title_runs ? title_runs.map(r => r.text).join('') : null;
            const author_runs = node.ownerText && (node.ownerText.runs || null);
            const author = author_runs ? author_runs.map(r => r.text).join('') : null;
            const views = node.viewCountText && (node.viewCountText.simpleText || (node.viewCountText.runs && node.viewCountText.runs.map(r => r.text).join('')));
            const length = node.lengthText && (node.lengthText.simpleText || null);
            return make_short_record({
                videoId: vid,
                source_renderer: 'videoRenderer_reelWatchEndpoint',
                source_url_type: src_kind,
                title: title || null,
                author: author || null,
                viewCountText: views || null,
                lengthText: length || null,
                thumbnailUrl: pick_thumbnail(node.thumbnail),
                raw: node
            });
        }

        function make_short_record(fields) {
            return Object.assign({
                id: fields.videoId,
                platform: 'youtube-shorts',
                url: 'https://www.youtube.com/shorts/' + fields.videoId
            }, fields);
        }

        function pick_thumbnail(thumb) {
            if (!thumb || !thumb.thumbnails || !thumb.thumbnails.length) return null;
            const last = thumb.thumbnails[thumb.thumbnails.length - 1];
            return last && last.url ? last.url : null;
        }

        function pick_first_url_in(node) {
            for (const hit of traverse_data(node, function (item, property) {
                if (property === 'thumbnail' && item && item.thumbnails) {
                    return pick_thumbnail(item);
                }
                return null;
            })) {
                if (hit) return hit;
            }
            return null;
        }
    }
);
