zeeschuimer.register_module(
    'YouTube Shorts (comments)',
    'youtube.com',
    function (response, source_platform_url, source_url) {
        let domain = source_platform_url.split("/")[2].toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
        if (!domain.endsWith('youtube.com')) {
            return [];
        }

        const url = typeof source_url === 'string' ? source_url : '';
        if (url.indexOf('/youtubei/v1/browse') < 0 && url.indexOf('/youtubei/v1/next') < 0) {
            return [];
        }

        if (!response) return [];

        let data;
        try {
            data = JSON.parse(response);
        } catch (e) {
            return [];
        }

        const entity_by_key = {};
        for (const payload of traverse_data(data, function (item, property) {
            if (property === 'commentEntityPayload' && item && item.key) return item;
            return null;
        })) {
            entity_by_key[payload.key] = payload;
        }

        if (Object.keys(entity_by_key).length === 0) return [];

        const video_id = find_shorts_video_id(data);

        const thread_shells = [];
        for (const shell of traverse_data(data, function (item, property) {
            if (property === 'commentViewModel' && item && item.commentKey) return item;
            return null;
        })) {
            thread_shells.push(shell);
        }

        if (thread_shells.length === 0) return [];

        const out = [];
        const seen_keys = new Set();
        for (const shell of thread_shells) {
            const key = shell.commentKey;
            if (seen_keys.has(key)) continue;
            seen_keys.add(key);
            const entity = entity_by_key[key];
            if (!entity) continue;
            const props = entity.properties || {};
            const author = entity.author || {};
            const toolbar = entity.toolbar || {};
            out.push({
                id: props.commentId || key,
                platform: 'youtube-shorts',
                url: video_id ? ('https://www.youtube.com/shorts/' + video_id) : null,
                commentKey: key,
                commentId: props.commentId || null,
                videoId: video_id,
                content: (props.content && props.content.content) || null,
                publishedTime: props.publishedTime || null,
                authorChannelId: author.channelId || null,
                authorDisplayName: author.displayName || null,
                authorAvatarUrl: author.avatarThumbnailUrl || null,
                likeCount: toolbar.likeCountLiked || toolbar.likeCountNotliked || null,
                replyCount: toolbar.replyCount || null,
                isReply: !!(shell.parentCommentKey || shell.replyLevel === 1),
                parentCommentKey: shell.parentCommentKey || null,
                raw: { shell: shell, entity: entity }
            });
        }
        return out;

        function find_shorts_video_id(data) {
            const ctx = data && data.responseContext;
            if (ctx && Array.isArray(ctx.serviceTrackingParams)) {
                for (const svc of ctx.serviceTrackingParams) {
                    if (!svc || !Array.isArray(svc.params)) continue;
                    for (const p of svc.params) {
                        if (p && p.key === 'video_id' && p.value) return p.value;
                    }
                }
            }
            for (const hit of traverse_data(data, function (item, property) {
                if (property === 'videoId' && typeof item === 'string' && /^[A-Za-z0-9_-]{11}$/.test(item)) return item;
                return null;
            })) {
                return hit;
            }
            return null;
        }
    },
    'youtube-shorts-comments'
);
