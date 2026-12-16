/**
 * The words the resolver reads titles, channel names and descriptions by, in English and
 * Turkish (docs/BRIEF.md, "Resolver", item 4). Data only: to teach the resolver a new cue, add
 * it here; no code needs to change.
 *
 * Every phrase is written as a person would write it, with its Turkish letters, and is matched
 * as whole words in comparison form (`text.ts`), so `canlı` also matches `CANLI` and `canli`,
 * and `live` never matches inside `oliver` or `livestream`. Whole words cut both ways: Turkish
 * adds suffixes to words, so the suffixed forms that turn up in titles are listed too
 * (`konser`, `konseri`, `konserde`). In a phrase, `#` stands for any number: `# hours`
 * matches `10 hours`.
 *
 * Cues are looked for in what is left of a video title once the song's own title and the
 * artists' names are taken out, so a song called "Live Forever" or a band called BTS does not
 * read as a live video or as behind the scenes.
 */
import type { VideoKind } from '@shared/match';

/** What a title cue can say about a video's kind. `audio-only` is an upload of the audio over a still image. */
export type KindCue = Exclude<VideoKind, 'other' | 'art-track'> | 'audio-only';

/**
 * Title cues for each kind. When several kinds' cues appear, a longer phrase that contains a
 * shorter one wins (`tiny desk concert` over `concert`, `lyric video` over `video`), and then
 * KIND_PRECEDENCE decides.
 */
export const KIND_CUES: Readonly<Record<KindCue, readonly string[]>> = {
  'music-video': [
    'official video',
    'official music video',
    'music video',
    'official mv',
    'mv',
    'm v',
    'video',
    'official clip',
    'clip',
    'video clip',
    'videoclip',
    'official 4k video',
    'official hd video',
    'performance video',
    'official performance video',
    'klip',
    'klibi',
    'resmi klip',
    'resmi video',
    'video klip',
    'videoklip',
    'official video klip',
    'clip officiel',
    'video oficial',
    'videoclipe oficial',
    'shot by',
    'dir by',
    'directed by',
    'a film by',
  ],
  visualizer: [
    'visualizer',
    'visualiser',
    'official visualizer',
    'official visualiser',
    'visualizer video',
    'audio visualizer',
    'official audio visualizer',
    'visual',
    'visuals',
    'official visual',
    'visual video',
    'animated video',
    'animation video',
  ],
  'lyric-video': [
    'lyric',
    'lyrics',
    'lyric video',
    'lyrics video',
    'lyricvideo',
    'official lyric video',
    'official lyrics video',
    'with lyrics',
    'lyric klip',
    'lyric visualizer',
    'official lyric visualizer',
    'sözleri',
    'sözler',
    'şarkı sözleri',
    'sözleriyle',
    'letra',
    'letras',
    'paroles',
    'çeviri',
    'türkçe çeviri',
    'altyazılı',
    'türkçe altyazılı',
    'translation',
  ],
  live: [
    'live',
    'live at',
    'live from',
    'live in',
    'live on',
    'live video',
    'official live video',
    'live performance',
    'canlı',
    'canlı performans',
    'canlı kayıt',
    'concert',
    'in concert',
    'konser',
    'konseri',
    'konserde',
    'konserinden',
    'tour',
    'turne',
    'festival',
    'on stage',
    'sahne',
    'sahnede',
    'unplugged',
    'mtv unplugged',
    'tonight show',
    'late show',
    'saturday night live',
    'en vivo',
    'ao vivo',
  ],
  session: [
    'session',
    'sessions',
    'studio session',
    'live session',
    'acoustic session',
    'akustik session',
    'stüdyo',
    'stüdyo performansı',
    'stüdyo kaydı',
    'studio performance',
    'performance',
    'performans',
    'acoustic',
    'acoustic performance',
    'akustik',
    'akustik performans',
    'colors show',
    'a colors show',
    'tiny desk',
    'tiny desk concert',
    'live lounge',
    'open mic',
    'dscvr',
    'vevo lift',
    'vevo ctrl',
    'sofar sounds',
    'kexp',
    'audiotree',
    'audiotree live',
    'one take',
    'on the radar',
    'from the block',
    'akustikhane',
    'tek çekim',
    'dance practice',
    'choreography',
  ],
  'behind-the-scenes': [
    'behind the scenes',
    'behind the scene',
    'bts',
    'making of',
    'the making of',
    'making film',
    'shooting sketch',
    'in the studio',
    'kamera arkası',
    'kamera arkasi',
    'çekim arkası',
    'klip çekimi',
    'vlog',
  ],
  'audio-only': [
    'audio',
    'official audio',
    'audio only',
    'full audio',
    'official song',
    'ses kaydı',
  ],
};

/**
 * Which kind wins when cues for several remain. Behind the scenes first, because it is never
 * the song whatever else the title says; audio before the rest, because "Live Audio" is still a
 * still image; live and session before the
 * time-locked kinds, because "Official Video (Live)" is a performance; lyric video before the
 * music video, because "(Official Video) [Lyrics]" is a fan's lyric upload.
 */
export const KIND_PRECEDENCE: readonly KindCue[] = [
  'behind-the-scenes',
  'audio-only',
  'live',
  'session',
  'lyric-video',
  'visualizer',
  'music-video',
];

/** Versions a recording or a video can be, besides the plain studio one. */
export type VersionFlag = 'live' | 'acoustic' | 'remix' | 'instrumental' | 'altered';

/**
 * Words that mark a version, in a Spotify title or a YouTube one. Unlike kind cues these do not
 * compete: "Live Acoustic Session" is both live and acoustic.
 */
export const VERSION_CUES: Readonly<Record<VersionFlag, readonly string[]>> = {
  live: [
    'live',
    'canlı',
    'unplugged',
    'concert',
    'konser',
    'konseri',
    'konserde',
    'en vivo',
    'ao vivo',
    'live version',
    'canlı performans',
  ],
  acoustic: [
    'acoustic',
    'akustik',
    'unplugged',
    'stripped',
    'piano version',
    'acoustic version',
    'akustik versiyon',
  ],
  remix: ['remix', 'rmx', 'remixed', 'rework', 'reworked', 'bootleg', 'vip mix', 'club mix'],
  instrumental: [
    'instrumental',
    'enstrümantal',
    'enstrumental',
    'altyapı',
    'type beat',
    'no vocals',
    'without vocals',
    'acapella',
    'a capella',
    'acappella',
  ],
  altered: [
    'slowed',
    'slowed down',
    'super slowed',
    'ultra slowed',
    'slowed reverb',
    'reverb',
    'reverbed',
    'sped up',
    'speed up',
    'spedup',
    'nightcore',
    'daycore',
    '8d',
    '8d audio',
    '16d',
    '3d audio',
    'bass boosted',
    'bass boost',
    'pitched',
    'chopped screwed',
    'lofi',
    'lo fi',
    'hızlandırılmış',
    'yavaşlatılmış',
  ],
};

/** Content that is never the right video, whatever the track. */
export type ContentReject = 'cover' | 'reaction' | 'karaoke' | 'fan-edit' | 'loop';

export const REJECT_CUES: Readonly<Record<ContentReject, readonly string[]>> = {
  cover: [
    'cover',
    'covers',
    'covered by',
    'cover by',
    'tribute',
    'parody',
    'parodi',
    'yorumluyor',
    'yorumuyla',
    'tutorial',
    'how to play',
    'nasıl çalınır',
    'guitar lesson',
    'piano tutorial',
    'chords',
    'akor',
    'akorları',
    'o ses türkiye',
    'the voice',
    'x factor',
    'got talent',
    'audition',
    'seçmeler',
  ],
  reaction: [
    'reaction',
    'reactions',
    'react',
    'reacts',
    'reacting',
    'first time hearing',
    'review',
    'tepki',
    'tepki veriyor',
    'reaksiyon',
    'dinliyor',
    'inceleme',
    'analiz',
    'analysis',
    'breakdown',
    'explained',
    'interview',
    'röportaj',
  ],
  karaoke: ['karaoke', 'karaoke version', 'sing along', 'backing track', 'minus one'],
  'fan-edit': [
    'fan made',
    'fanmade',
    'fan video',
    'fan edit',
    'fan cam',
    'fancam',
    'unofficial video',
    'unofficial music video',
    'amv',
    'gmv',
    'edit audio',
    'tiktok',
    'tik tok',
    'mashup',
    'hayran yapımı',
    'whatsapp',
    'durum videosu',
    'status video',
  ],
  loop: [
    '# hour',
    '# hours',
    'one hour',
    'hour loop',
    '# saat',
    '# saatlik',
    'loop',
    'looped',
    'on repeat',
    'full album',
    'tam albüm',
  ],
};

/** Words that say the uploader presents the video as official. */
export const OFFICIAL_WORDS: readonly string[] = [
  'official',
  'resmi',
  'officiel',
  'oficial',
  'ufficiale',
  'offiziell',
];

/** A teaser, trailer or Short: not the whole song. */
export const TEASER_CUES: readonly string[] = [
  'teaser',
  'trailer',
  'fragman',
  'snippet',
  'preview',
  'önizleme',
  'çok yakında',
  'coming soon',
  'shorts',
];

/**
 * Phrases that mean nothing for kind or version but contain words that would: "Studio Version"
 * is the studio audio, not a session; "Radio Edit" is not a fan edit. Matching one hides the
 * words inside it from every other table.
 */
export const NEUTRAL_PHRASES: readonly string[] = [
  'studio version',
  'album version',
  'original version',
  'single version',
  'radio edit',
  'radio version',
  'remastered',
  'remaster',
  'explicit',
  'clean',
  'uncensored',
  'sansürsüz',
];

// ---- Spotify titles -------------------------------------------------------------------------

/** First words of a bracketed or dashed part that credits featured artists: `(feat. X)`. */
export const FEATURING_WORDS: readonly string[] = ['feat', 'ft', 'featuring'];

/** First words of a part that credits a producer: `(prod. X)`. */
export const PRODUCER_WORDS: readonly string[] = ['prod', 'produced', 'producer', 'prodby'];

/**
 * Words a bracketed or dashed part may be made of entirely and still be a decoration Spotify
 * adds to a title (`- Remastered 2011`, `(Deluxe Edition)`, `- Radio Edit`), with any numbers
 * and ordinals (`25th Anniversary`). Taken out for matching; they never change which video is
 * right.
 */
export const DECORATION_WORDS: readonly string[] = [
  'remaster',
  'remastered',
  'remasterizado',
  'remasterizada',
  'remasterizzato',
  'version',
  'versiyon',
  'versiyonu',
  'edit',
  'mix',
  'mono',
  'stereo',
  'deluxe',
  'edition',
  'bonus',
  'track',
  'explicit',
  'clean',
  'single',
  'album',
  'radio',
  'original',
  'orijinal',
  'extended',
  'short',
  'long',
  'anniversary',
  're',
  'recorded',
  'rerecorded',
  'digital',
  'digitally',
  'expanded',
  'special',
  'hd',
  'hq',
  'mastered',
  'for',
  'demo',
  'sansürsüz',
  'uncensored',
  'yıl',
  'dönüm',
];

/**
 * Words that, in a part starting with "from", make it a soundtrack credit:
 * `- From "Yeşilçam" Soundtrack`, `(From the Motion Picture …)`.
 */
export const SOUNDTRACK_WORDS: readonly string[] = [
  'soundtrack',
  'motion',
  'picture',
  'film',
  'movie',
  'series',
  'ost',
  'dizi',
  'müziği',
  'müzikleri',
];

/** Words before "remix" that are not a remixer's name: "Official Remix", "Club Remix". */
export const NOT_A_REMIXER: readonly string[] = [
  'official',
  'original',
  'the',
  'radio',
  'club',
  'extended',
  'new',
  'yeni',
  'single',
  'vip',
  'remix',
];

/** Album artists that name no one. */
export const NO_ARTIST: readonly string[] = [
  'various artists',
  'çeşitli sanatçılar',
  'unknown artist',
];

// ---- Channels and descriptions --------------------------------------------------------------

/**
 * What artists append to their name for their own channel: `Gölge Official`, `Gölge TV`,
 * `GölgeMusic`. (VEVO is scored on its own: only artists and labels get a VEVO channel.)
 */
export const ARTIST_CHANNEL_SUFFIXES: readonly string[] = [
  'official',
  'officiel',
  'oficial',
  'offical',
  'resmi',
  'music',
  'müzik',
  'tv',
  'channel',
  'kanal',
  'kanalı',
  'official channel',
];

/**
 * Labels and distributors whose channels carry official videos. A short list to start from,
 * matched on the whole channel name; extend it with the labels in the library. Any channel
 * whose name ends in "VEVO" counts as one too.
 */
export const LABEL_CHANNELS: readonly string[] = [
  'DokuzSekiz Müzik',
  'Avrupa Müzik',
  'Poll Production',
  'Esen Müzik',
  'DMC',
  'netd müzik',
  'Seyhan Müzik',
  'Kalan Müzik',
  'Sony Music Türkiye',
  'Universal Music Türkiye',
  'Warner Music Turkey',
  'HYBE LABELS',
  'Atlantic Records',
  'Def Jam Recordings',
  'Columbia Records',
  'Interscope Records',
];

/**
 * Stations, studios and venues that film artists playing their own songs. What they upload is as
 * official as a live or studio clip gets. Matched on the whole channel name, like the labels;
 * extend it with the ones in the library.
 */
export const SESSION_CHANNELS: readonly string[] = [
  'Akustikhane',
  'JoyTurk',
  'Kral Pop',
  'PowerTürk TV',
  'Zorlu PSM',
  'COLORS',
  'KEXP',
  'NPR Music',
  'Audiotree',
  'Sofar Sounds',
  'La Blogothèque',
  'BBC Radio 1',
  'BBC Radio 1Xtra',
  'BBC Music',
  'triple j',
  'Genius',
  'On The Radar Radio',
  'From The Block',
  'ARTE Concert',
  'Boiler Room',
];

/** Words in a channel's name that mark a fan or re-upload channel. */
export const FAN_CHANNEL_WORDS: readonly string[] = [
  'lyrics',
  'lyric',
  'sözleri',
  'sözler',
  'letra',
  'letras',
  'paroles',
  'slowed',
  'reverb',
  'nightcore',
  '8d',
  'sped',
  'speed',
  'karaoke',
  'cover',
  'covers',
  'edits',
  'fan',
  'fans',
  'fanpage',
  'lofi',
  'bass boosted',
  'arşiv',
  'arşivi',
  'archive',
  'hayran',
  'hayranları',
  'tepki',
  'reaction',
  'reactions',
];

/** How the descriptions of YouTube's auto-generated art tracks begin. */
export const ART_TRACK_DESCRIPTION_STARTS: readonly string[] = ['provided to youtube by'];

/** Found anywhere in a description, also marks an auto-generated art track. */
export const ART_TRACK_DESCRIPTION_CUES: readonly string[] = ['auto generated by youtube'];

/**
 * Credits that only a video has: a director, a cinematographer, an editor, a cast. A title
 * with no kind cue whose description credits these is a music video.
 */
export const VIDEO_CREDIT_CUES: readonly string[] = [
  'directed by',
  'director',
  'dir by',
  'director of photography',
  'dop',
  'video by',
  'shot by',
  'yönetmen',
  'klip yönetmeni',
  'görüntü yönetmeni',
  'kurgu',
  'oyuncular',
  'cast',
  'colorist',
  'renk düzenleme',
  'gaffer',
];
