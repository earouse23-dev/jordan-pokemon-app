// Public Japanese set IDs, release years, printed counts and localized titles from TCGdex.
// English aliases are curated from grading labels. Keep ambiguous sets out.
// https://api.tcgdex.net/v2/ja/sets/{id}
const sets = [
  ["SV2a", 2023, 165, "ポケモンカード151", "151", "Pokémon Card 151", "Pokémon 151", "Card 151"],
  ["S12a", 2022, 172, "VSTARユニバース", "VSTAR Universe", "High Class Pack VSTAR Universe", "VSTAR Universe High Class Expansion", "Card Game Sword & Shield VSTAR Universe High Class Expansion"],
  ["M2a", 2025, 193, "MEGAドリームex", "Mega Dream ex", "High Class Pack Mega Dream ex"],
  ["S8a", 2021, 28, "25th アニバーサリーコレクション", "25th Anniversary Collection"],
  ["M3", 2026, 80, "ムニキスゼロ", "Nihil Zero", "Nullifying Zero"],
  ["M1L", 2025, 63, "メガブレイブ", "Mega Brave"],
  ["M1S", 2025, 63, "メガシンフォニア", "Mega Symphonia"],
  ["M2", 2025, 80, "インフェルノX", "Inferno X"],
  ["M4", 2026, 83, "ニンジャスピナー", "Ninja Spinner"],
  ["M5", 2026, 81, "アビスアイ", "Abyss Eye"],
  ["SV8a", 2024, 187, "テラスタルフェスex", "Terastal Fest ex", "High Class Pack: Terastal Fest ex", "High Class Pack Terastal Fest ex"],
  ["SV4a", 2023, 190, "シャイニートレジャーex", "Shiny Treasure ex", "High Class Pack Shiny Treasure ex"],
  ["SV11W", 2025, 86, "ホワイトフレア", "White Flare"],
  ["SV11B", 2025, 86, "ブラックボルト", "Black Bolt"],
  ["SV10", 2025, 98, "ロケット団の栄光", "Glory of Team Rocket", "Glory of the Rocket Gang"],
  ["SV9", 2025, 100, "バトルパートナーズ", "Battle Partners"],
  ["SV9a", 2025, 63, "熱風のアリーナ", "Heat Wave Arena", "Heat Wave Arena Expansion Pack"],
  ["SV8", 2024, 106, "超電ブレイカー", "Super Electric Breaker"],
  ["SV7", 2024, 102, "ステラミラクル", "Stellar Miracle"],
  ["SV7a", 2024, 64, "楽園ドラゴーナ", "Paradise Dragona"],
  ["SV6a", 2024, 64, "ナイトワンダラー", "Night Wanderer"],
  ["SV6", 2024, 101, "変幻の仮面", "Mask of Change", "Transformation Mask"],
  ["SV5a", 2024, 66, "クリムゾンヘイズ", "Crimson Haze"],
  ["SV5M", 2024, 71, "サイバージャッジ", "Cyber Judge"],
  ["SV5K", 2024, 71, "ワイルドフォース", "Wild Force"],
  ["SV4K", 2023, 66, "古代の咆哮", "Ancient Roar"],
  ["SV4M", 2023, 66, "未来の一閃", "Future Flash"],
  ["SV3", 2023, 108, "黒炎の支配者", "Ruler of the Black Flame"],
  ["SV3a", 2023, 62, "レイジングサーフ", "Raging Surf"],
  ["SV2D", 2023, 71, "クレイバースト", "Clay Burst"],
  ["SV2P", 2023, 71, "スノーハザード", "Snow Hazard"],
  ["SV1a", 2023, 73, "トリプレットビート", "Triplet Beat"],
  ["SV1V", 2023, 78, "バイオレットex", "Violet ex"],
  ["SV1S", 2023, 78, "スカーレットex", "Scarlet ex"],
  ["S12", 2022, 98, "パラダイムトリガー", "Paradigm Trigger"],
  ["S11a", 2022, 68, "白熱のアルカナ", "Incandescent Arcana"],
  ["S11", 2022, 100, "ロストアビス", "Lost Abyss"],
  ["S10a", 2022, 71, "ダークファンタズマ", "Dark Phantasma"],
  ["S10b", 2022, 71, "Pokémon GO", "Pokémon GO", "GO"],
  ["S10D", 2022, 67, "タイムゲイザー", "Time Gazer"],
  ["S9a", 2022, 67, "バトルリージョン", "Battle Region"],
  ["S9", 2022, 100, "スターバース", "Star Birth"],
  ["S8b", 2021, 184, "VMAXクライマックス", "VMAX Climax", "High Class Pack VMAX Climax"],
  ["S8", 2021, 100, "フュージョンアーツ", "Fusion Arts"],
  ["S7R", 2021, 67, "蒼空ストリーム", "Blue Sky Stream"],
  ["S7D", 2021, 67, "摩天パーフェクト", "Skyscraping Perfection"],
  ["S6a", 2021, 69, "イーブイヒーローズ", "Eevee Heroes"],
  ["S6H", 2021, 70, "白銀のランス", "Silver Lance"],
  ["S6K", 2021, 70, "漆黒のガイスト", "Jet-Black Spirit"],
  ["S5R", 2021, 70, "連撃マスター", "Rapid Strike Master"],
  ["S5I", 2021, 70, "一撃マスター", "Single Strike Master"],
  ["S5a", 2021, 70, "双璧のファイター", "Matchless Fighters"],
  ["S4a", 2020, 190, "シャイニースターV", "Shiny Star V"],
  ["S4", 2020, 100, "仰天のボルテッカー", "Astonishing Volt Tackle"],
  ["S3a", 2020, 76, "伝説の鼓動", "Legendary Heartbeat"],
  ["S3", 2020, 100, "ムゲンゾーン", "Infinity Zone"],
  ["S2a", 2020, 70, "爆炎ウォーカー", "Explosive Walker"],
  ["S2", 2020, 96, "反逆クラッシュ", "Rebellion Crash"],
  ["S1a", 2020, 70, "VMAXライジング", "VMAX Rising"],
  ["S1H", 2019, 60, "シールド", "Shield"],
  ["S1W", 2019, 60, "ソード", "Sword"],
  ["SM12a", 2019, 173, "TAG TEAM GX タッグオールスターズ", "TAG TEAM GX: Tag All Stars", "Tag Team GX All Stars"],
  ["SM12", 2019, 95, "オルタージェネシス", "Alter Genesis"],
  ["SM11b", 2019, 49, "ドリームリーグ", "Dream League"],
  ["SM11a", 2019, 64, "リミックスバウト", "Remix Bout"],
  ["SM11", 2019, 94, "ミラクルツイン", "Miracle Twin"],
  ["SM10a", 2019, 54, "ジージーエンド", "GG End"],
  ["SM10b", 2019, 54, "スカイレジェンド", "Sky Legend"],
  ["SM10", 2019, 95, "ダブルブレイズ", "Double Blaze"],
  ["SM9", 2018, 95, "タッグボルト", "Tag Bolt"],
  ["SM8b", 2018, 150, "GXウルトラシャイニー", "GX Ultra Shiny", "Ultra Shiny GX"],
  ["SM8a", 2018, 52, "ダークオーダー", "Dark Order"],
  ["SM8", 2018, 95, "超爆インパクト", "Super-Burst Impact"],
  ["SM6b", 2018, 66, "チャンピオンロード", "Champion Road"],
  ["SM2L", 2017, 50, "アローラの月光", "Alolan Moonlight"],
  ["XY7", 2015, 81, "バンデットリング", "Bandit Ring"],
];

// National Pokédex pairs from https://github.com/sindresorhus/pokemon
// (data/en.json and data/ja.json). This is a local lookup, never a live request.
/* @license
MIT License

Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/
const species = new Map([
  ["bulbasaur", "フシギダネ"], ["ivysaur", "フシギソウ"], ["venusaur", "フシギバナ"],
  ["charmander", "ヒトカゲ"], ["charmeleon", "リザード"], ["charizard", "リザードン"],
  ["squirtle", "ゼニガメ"], ["wartortle", "カメール"], ["blastoise", "カメックス"],
  ["caterpie", "キャタピー"], ["metapod", "トランセル"], ["butterfree", "バタフリー"],
  ["weedle", "ビードル"], ["kakuna", "コクーン"], ["beedrill", "スピアー"],
  ["pidgey", "ポッポ"], ["pidgeotto", "ピジョン"], ["pidgeot", "ピジョット"],
  ["rattata", "コラッタ"], ["raticate", "ラッタ"], ["spearow", "オニスズメ"],
  ["fearow", "オニドリル"], ["ekans", "アーボ"], ["arbok", "アーボック"],
  ["pikachu", "ピカチュウ"], ["raichu", "ライチュウ"], ["sandshrew", "サンド"],
  ["sandslash", "サンドパン"], ["nidoran♀", "ニドラン♀"], ["nidorina", "ニドリーナ"],
  ["nidoqueen", "ニドクイン"], ["nidoran♂", "ニドラン♂"], ["nidorino", "ニドリーノ"],
  ["nidoking", "ニドキング"], ["clefairy", "ピッピ"], ["clefable", "ピクシー"],
  ["vulpix", "ロコン"], ["ninetales", "キュウコン"], ["jigglypuff", "プリン"],
  ["wigglytuff", "プクリン"], ["zubat", "ズバット"], ["golbat", "ゴルバット"],
  ["oddish", "ナゾノクサ"], ["gloom", "クサイハナ"], ["vileplume", "ラフレシア"],
  ["paras", "パラス"], ["parasect", "パラセクト"], ["venonat", "コンパン"],
  ["venomoth", "モルフォン"], ["diglett", "ディグダ"], ["dugtrio", "ダグトリオ"],
  ["meowth", "ニャース"], ["persian", "ペルシアン"], ["psyduck", "コダック"],
  ["golduck", "ゴルダック"], ["mankey", "マンキー"], ["primeape", "オコリザル"],
  ["growlithe", "ガーディ"], ["arcanine", "ウインディ"], ["poliwag", "ニョロモ"],
  ["poliwhirl", "ニョロゾ"], ["poliwrath", "ニョロボン"], ["abra", "ケーシィ"],
  ["kadabra", "ユンゲラー"], ["alakazam", "フーディン"], ["machop", "ワンリキー"],
  ["machoke", "ゴーリキー"], ["machamp", "カイリキー"], ["bellsprout", "マダツボミ"],
  ["weepinbell", "ウツドン"], ["victreebel", "ウツボット"], ["tentacool", "メノクラゲ"],
  ["tentacruel", "ドククラゲ"], ["geodude", "イシツブテ"], ["graveler", "ゴローン"],
  ["golem", "ゴローニャ"], ["ponyta", "ポニータ"], ["rapidash", "ギャロップ"],
  ["slowpoke", "ヤドン"], ["slowbro", "ヤドラン"], ["magnemite", "コイル"],
  ["magneton", "レアコイル"], ["farfetch'd", "カモネギ"], ["doduo", "ドードー"],
  ["dodrio", "ドードリオ"], ["seel", "パウワウ"], ["dewgong", "ジュゴン"],
  ["grimer", "ベトベター"], ["muk", "ベトベトン"], ["shellder", "シェルダー"],
  ["cloyster", "パルシェン"], ["gastly", "ゴース"], ["haunter", "ゴースト"],
  ["gengar", "ゲンガー"], ["onix", "イワーク"], ["drowzee", "スリープ"],
  ["hypno", "スリーパー"], ["krabby", "クラブ"], ["kingler", "キングラー"],
  ["voltorb", "ビリリダマ"], ["electrode", "マルマイン"], ["exeggcute", "タマタマ"],
  ["exeggutor", "ナッシー"], ["cubone", "カラカラ"], ["marowak", "ガラガラ"],
  ["hitmonlee", "サワムラー"], ["hitmonchan", "エビワラー"], ["lickitung", "ベロリンガ"],
  ["koffing", "ドガース"], ["weezing", "マタドガス"], ["rhyhorn", "サイホーン"],
  ["rhydon", "サイドン"], ["chansey", "ラッキー"], ["tangela", "モンジャラ"],
  ["kangaskhan", "ガルーラ"], ["horsea", "タッツー"], ["seadra", "シードラ"],
  ["goldeen", "トサキント"], ["seaking", "アズマオウ"], ["staryu", "ヒトデマン"],
  ["starmie", "スターミー"], ["mr. mime", "バリヤード"], ["scyther", "ストライク"],
  ["jynx", "ルージュラ"], ["electabuzz", "エレブー"], ["magmar", "ブーバー"],
  ["pinsir", "カイロス"], ["tauros", "ケンタロス"], ["magikarp", "コイキング"],
  ["gyarados", "ギャラドス"], ["lapras", "ラプラス"], ["ditto", "メタモン"],
  ["eevee", "イーブイ"], ["vaporeon", "シャワーズ"], ["jolteon", "サンダース"],
  ["flareon", "ブースター"], ["porygon", "ポリゴン"], ["omanyte", "オムナイト"],
  ["omastar", "オムスター"], ["kabuto", "カブト"], ["kabutops", "カブトプス"],
  ["aerodactyl", "プテラ"], ["snorlax", "カビゴン"], ["articuno", "フリーザー"],
  ["zapdos", "サンダー"], ["moltres", "ファイヤー"], ["dratini", "ミニリュウ"],
  ["dragonair", "ハクリュー"], ["dragonite", "カイリュー"], ["mewtwo", "ミュウツー"],
  ["mew", "ミュウ"], ["chikorita", "チコリータ"], ["bayleef", "ベイリーフ"],
  ["meganium", "メガニウム"], ["cyndaquil", "ヒノアラシ"], ["quilava", "マグマラシ"],
  ["typhlosion", "バクフーン"], ["totodile", "ワニノコ"], ["croconaw", "アリゲイツ"],
  ["feraligatr", "オーダイル"], ["sentret", "オタチ"], ["furret", "オオタチ"],
  ["hoothoot", "ホーホー"], ["noctowl", "ヨルノズク"], ["ledyba", "レディバ"],
  ["ledian", "レディアン"], ["spinarak", "イトマル"], ["ariados", "アリアドス"],
  ["crobat", "クロバット"], ["chinchou", "チョンチー"], ["lanturn", "ランターン"],
  ["pichu", "ピチュー"], ["cleffa", "ピィ"], ["igglybuff", "ププリン"],
  ["togepi", "トゲピー"], ["togetic", "トゲチック"], ["natu", "ネイティ"],
  ["xatu", "ネイティオ"], ["mareep", "メリープ"], ["flaaffy", "モココ"],
  ["ampharos", "デンリュウ"], ["bellossom", "キレイハナ"], ["marill", "マリル"],
  ["azumarill", "マリルリ"], ["sudowoodo", "ウソッキー"], ["politoed", "ニョロトノ"],
  ["hoppip", "ハネッコ"], ["skiploom", "ポポッコ"], ["jumpluff", "ワタッコ"],
  ["aipom", "エイパム"], ["sunkern", "ヒマナッツ"], ["sunflora", "キマワリ"],
  ["yanma", "ヤンヤンマ"], ["wooper", "ウパー"], ["quagsire", "ヌオー"],
  ["espeon", "エーフィ"], ["umbreon", "ブラッキー"], ["murkrow", "ヤミカラス"],
  ["slowking", "ヤドキング"], ["misdreavus", "ムウマ"], ["unown", "アンノーン"],
  ["wobbuffet", "ソーナンス"], ["girafarig", "キリンリキ"], ["pineco", "クヌギダマ"],
  ["forretress", "フォレトス"], ["dunsparce", "ノコッチ"], ["gligar", "グライガー"],
  ["steelix", "ハガネール"], ["snubbull", "ブルー"], ["granbull", "グランブル"],
  ["qwilfish", "ハリーセン"], ["scizor", "ハッサム"], ["shuckle", "ツボツボ"],
  ["heracross", "ヘラクロス"], ["sneasel", "ニューラ"], ["teddiursa", "ヒメグマ"],
  ["ursaring", "リングマ"], ["slugma", "マグマッグ"], ["magcargo", "マグカルゴ"],
  ["swinub", "ウリムー"], ["piloswine", "イノムー"], ["corsola", "サニーゴ"],
  ["remoraid", "テッポウオ"], ["octillery", "オクタン"], ["delibird", "デリバード"],
  ["mantine", "マンタイン"], ["skarmory", "エアームド"], ["houndour", "デルビル"],
  ["houndoom", "ヘルガー"], ["kingdra", "キングドラ"], ["phanpy", "ゴマゾウ"],
  ["donphan", "ドンファン"], ["porygon2", "ポリゴン２"], ["stantler", "オドシシ"],
  ["smeargle", "ドーブル"], ["tyrogue", "バルキー"], ["hitmontop", "カポエラー"],
  ["smoochum", "ムチュール"], ["elekid", "エレキッド"], ["magby", "ブビィ"],
  ["miltank", "ミルタンク"], ["blissey", "ハピナス"], ["raikou", "ライコウ"],
  ["entei", "エンテイ"], ["suicune", "スイクン"], ["larvitar", "ヨーギラス"],
  ["pupitar", "サナギラス"], ["tyranitar", "バンギラス"], ["lugia", "ルギア"],
  ["ho-oh", "ホウオウ"], ["celebi", "セレビィ"], ["treecko", "キモリ"],
  ["grovyle", "ジュプトル"], ["sceptile", "ジュカイン"], ["torchic", "アチャモ"],
  ["combusken", "ワカシャモ"], ["blaziken", "バシャーモ"], ["mudkip", "ミズゴロウ"],
  ["marshtomp", "ヌマクロー"], ["swampert", "ラグラージ"], ["poochyena", "ポチエナ"],
  ["mightyena", "グラエナ"], ["zigzagoon", "ジグザグマ"], ["linoone", "マッスグマ"],
  ["wurmple", "ケムッソ"], ["silcoon", "カラサリス"], ["beautifly", "アゲハント"],
  ["cascoon", "マユルド"], ["dustox", "ドクケイル"], ["lotad", "ハスボー"],
  ["lombre", "ハスブレロ"], ["ludicolo", "ルンパッパ"], ["seedot", "タネボー"],
  ["nuzleaf", "コノハナ"], ["shiftry", "ダーテング"], ["taillow", "スバメ"],
  ["swellow", "オオスバメ"], ["wingull", "キャモメ"], ["pelipper", "ペリッパー"],
  ["ralts", "ラルトス"], ["kirlia", "キルリア"], ["gardevoir", "サーナイト"],
  ["surskit", "アメタマ"], ["masquerain", "アメモース"], ["shroomish", "キノココ"],
  ["breloom", "キノガッサ"], ["slakoth", "ナマケロ"], ["vigoroth", "ヤルキモノ"],
  ["slaking", "ケッキング"], ["nincada", "ツチニン"], ["ninjask", "テッカニン"],
  ["shedinja", "ヌケニン"], ["whismur", "ゴニョニョ"], ["loudred", "ドゴーム"],
  ["exploud", "バクオング"], ["makuhita", "マクノシタ"], ["hariyama", "ハリテヤマ"],
  ["azurill", "ルリリ"], ["nosepass", "ノズパス"], ["skitty", "エネコ"],
  ["delcatty", "エネコロロ"], ["sableye", "ヤミラミ"], ["mawile", "クチート"],
  ["aron", "ココドラ"], ["lairon", "コドラ"], ["aggron", "ボスゴドラ"],
  ["meditite", "アサナン"], ["medicham", "チャーレム"], ["electrike", "ラクライ"],
  ["manectric", "ライボルト"], ["plusle", "プラスル"], ["minun", "マイナン"],
  ["volbeat", "バルビート"], ["illumise", "イルミーゼ"], ["roselia", "ロゼリア"],
  ["gulpin", "ゴクリン"], ["swalot", "マルノーム"], ["carvanha", "キバニア"],
  ["sharpedo", "サメハダー"], ["wailmer", "ホエルコ"], ["wailord", "ホエルオー"],
  ["numel", "ドンメル"], ["camerupt", "バクーダ"], ["torkoal", "コータス"],
  ["spoink", "バネブー"], ["grumpig", "ブーピッグ"], ["spinda", "パッチール"],
  ["trapinch", "ナックラー"], ["vibrava", "ビブラーバ"], ["flygon", "フライゴン"],
  ["cacnea", "サボネア"], ["cacturne", "ノクタス"], ["swablu", "チルット"],
  ["altaria", "チルタリス"], ["zangoose", "ザングース"], ["seviper", "ハブネーク"],
  ["lunatone", "ルナトーン"], ["solrock", "ソルロック"], ["barboach", "ドジョッチ"],
  ["whiscash", "ナマズン"], ["corphish", "ヘイガニ"], ["crawdaunt", "シザリガー"],
  ["baltoy", "ヤジロン"], ["claydol", "ネンドール"], ["lileep", "リリーラ"],
  ["cradily", "ユレイドル"], ["anorith", "アノプス"], ["armaldo", "アーマルド"],
  ["feebas", "ヒンバス"], ["milotic", "ミロカロス"], ["castform", "ポワルン"],
  ["kecleon", "カクレオン"], ["shuppet", "カゲボウズ"], ["banette", "ジュペッタ"],
  ["duskull", "ヨマワル"], ["dusclops", "サマヨール"], ["tropius", "トロピウス"],
  ["chimecho", "チリーン"], ["absol", "アブソル"], ["wynaut", "ソーナノ"],
  ["snorunt", "ユキワラシ"], ["glalie", "オニゴーリ"], ["spheal", "タマザラシ"],
  ["sealeo", "トドグラー"], ["walrein", "トドゼルガ"], ["clamperl", "パールル"],
  ["huntail", "ハンテール"], ["gorebyss", "サクラビス"], ["relicanth", "ジーランス"],
  ["luvdisc", "ラブカス"], ["bagon", "タツベイ"], ["shelgon", "コモルー"],
  ["salamence", "ボーマンダ"], ["beldum", "ダンバル"], ["metang", "メタング"],
  ["metagross", "メタグロス"], ["regirock", "レジロック"], ["regice", "レジアイス"],
  ["registeel", "レジスチル"], ["latias", "ラティアス"], ["latios", "ラティオス"],
  ["kyogre", "カイオーガ"], ["groudon", "グラードン"], ["rayquaza", "レックウザ"],
  ["jirachi", "ジラーチ"], ["deoxys", "デオキシス"], ["turtwig", "ナエトル"],
  ["grotle", "ハヤシガメ"], ["torterra", "ドダイトス"], ["chimchar", "ヒコザル"],
  ["monferno", "モウカザル"], ["infernape", "ゴウカザル"], ["piplup", "ポッチャマ"],
  ["prinplup", "ポッタイシ"], ["empoleon", "エンペルト"], ["starly", "ムックル"],
  ["staravia", "ムクバード"], ["staraptor", "ムクホーク"], ["bidoof", "ビッパ"],
  ["bibarel", "ビーダル"], ["kricketot", "コロボーシ"], ["kricketune", "コロトック"],
  ["shinx", "コリンク"], ["luxio", "ルクシオ"], ["luxray", "レントラー"],
  ["budew", "スボミー"], ["roserade", "ロズレイド"], ["cranidos", "ズガイドス"],
  ["rampardos", "ラムパルド"], ["shieldon", "タテトプス"], ["bastiodon", "トリデプス"],
  ["burmy", "ミノムッチ"], ["wormadam", "ミノマダム"], ["mothim", "ガーメイル"],
  ["combee", "ミツハニー"], ["vespiquen", "ビークイン"], ["pachirisu", "パチリス"],
  ["buizel", "ブイゼル"], ["floatzel", "フローゼル"], ["cherubi", "チェリンボ"],
  ["cherrim", "チェリム"], ["shellos", "カラナクシ"], ["gastrodon", "トリトドン"],
  ["ambipom", "エテボース"], ["drifloon", "フワンテ"], ["drifblim", "フワライド"],
  ["buneary", "ミミロル"], ["lopunny", "ミミロップ"], ["mismagius", "ムウマージ"],
  ["honchkrow", "ドンカラス"], ["glameow", "ニャルマー"], ["purugly", "ブニャット"],
  ["chingling", "リーシャン"], ["stunky", "スカンプー"], ["skuntank", "スカタンク"],
  ["bronzor", "ドーミラー"], ["bronzong", "ドータクン"], ["bonsly", "ウソハチ"],
  ["mime jr.", "マネネ"], ["happiny", "ピンプク"], ["chatot", "ペラップ"],
  ["spiritomb", "ミカルゲ"], ["gible", "フカマル"], ["gabite", "ガバイト"],
  ["garchomp", "ガブリアス"], ["munchlax", "ゴンベ"], ["riolu", "リオル"],
  ["lucario", "ルカリオ"], ["hippopotas", "ヒポポタス"], ["hippowdon", "カバルドン"],
  ["skorupi", "スコルピ"], ["drapion", "ドラピオン"], ["croagunk", "グレッグル"],
  ["toxicroak", "ドクロッグ"], ["carnivine", "マスキッパ"], ["finneon", "ケイコウオ"],
  ["lumineon", "ネオラント"], ["mantyke", "タマンタ"], ["snover", "ユキカブリ"],
  ["abomasnow", "ユキノオー"], ["weavile", "マニューラ"], ["magnezone", "ジバコイル"],
  ["lickilicky", "ベロベルト"], ["rhyperior", "ドサイドン"], ["tangrowth", "モジャンボ"],
  ["electivire", "エレキブル"], ["magmortar", "ブーバーン"], ["togekiss", "トゲキッス"],
  ["yanmega", "メガヤンマ"], ["leafeon", "リーフィア"], ["glaceon", "グレイシア"],
  ["gliscor", "グライオン"], ["mamoswine", "マンムー"], ["porygon-z", "ポリゴンＺ"],
  ["gallade", "エルレイド"], ["probopass", "ダイノーズ"], ["dusknoir", "ヨノワール"],
  ["froslass", "ユキメノコ"], ["rotom", "ロトム"], ["uxie", "ユクシー"],
  ["mesprit", "エムリット"], ["azelf", "アグノム"], ["dialga", "ディアルガ"],
  ["palkia", "パルキア"], ["heatran", "ヒードラン"], ["regigigas", "レジギガス"],
  ["giratina", "ギラティナ"], ["cresselia", "クレセリア"], ["phione", "フィオネ"],
  ["manaphy", "マナフィ"], ["darkrai", "ダークライ"], ["shaymin", "シェイミ"],
  ["arceus", "アルセウス"], ["victini", "ビクティニ"], ["snivy", "ツタージャ"],
  ["servine", "ジャノビー"], ["serperior", "ジャローダ"], ["tepig", "ポカブ"],
  ["pignite", "チャオブー"], ["emboar", "エンブオー"], ["oshawott", "ミジュマル"],
  ["dewott", "フタチマル"], ["samurott", "ダイケンキ"], ["patrat", "ミネズミ"],
  ["watchog", "ミルホッグ"], ["lillipup", "ヨーテリー"], ["herdier", "ハーデリア"],
  ["stoutland", "ムーランド"], ["purrloin", "チョロネコ"], ["liepard", "レパルダス"],
  ["pansage", "ヤナップ"], ["simisage", "ヤナッキー"], ["pansear", "バオップ"],
  ["simisear", "バオッキー"], ["panpour", "ヒヤップ"], ["simipour", "ヒヤッキー"],
  ["munna", "ムンナ"], ["musharna", "ムシャーナ"], ["pidove", "マメパト"],
  ["tranquill", "ハトーボー"], ["unfezant", "ケンホロウ"], ["blitzle", "シママ"],
  ["zebstrika", "ゼブライカ"], ["roggenrola", "ダンゴロ"], ["boldore", "ガントル"],
  ["gigalith", "ギガイアス"], ["woobat", "コロモリ"], ["swoobat", "ココロモリ"],
  ["drilbur", "モグリュー"], ["excadrill", "ドリュウズ"], ["audino", "タブンネ"],
  ["timburr", "ドッコラー"], ["gurdurr", "ドテッコツ"], ["conkeldurr", "ローブシン"],
  ["tympole", "オタマロ"], ["palpitoad", "ガマガル"], ["seismitoad", "ガマゲロゲ"],
  ["throh", "ナゲキ"], ["sawk", "ダゲキ"], ["sewaddle", "クルミル"],
  ["swadloon", "クルマユ"], ["leavanny", "ハハコモリ"], ["venipede", "フシデ"],
  ["whirlipede", "ホイーガ"], ["scolipede", "ペンドラー"], ["cottonee", "モンメン"],
  ["whimsicott", "エルフーン"], ["petilil", "チュリネ"], ["lilligant", "ドレディア"],
  ["basculin", "バスラオ"], ["sandile", "メグロコ"], ["krokorok", "ワルビル"],
  ["krookodile", "ワルビアル"], ["darumaka", "ダルマッカ"], ["darmanitan", "ヒヒダルマ"],
  ["maractus", "マラカッチ"], ["dwebble", "イシズマイ"], ["crustle", "イワパレス"],
  ["scraggy", "ズルッグ"], ["scrafty", "ズルズキン"], ["sigilyph", "シンボラー"],
  ["yamask", "デスマス"], ["cofagrigus", "デスカーン"], ["tirtouga", "プロトーガ"],
  ["carracosta", "アバゴーラ"], ["archen", "アーケン"], ["archeops", "アーケオス"],
  ["trubbish", "ヤブクロン"], ["garbodor", "ダストダス"], ["zorua", "ゾロア"],
  ["zoroark", "ゾロアーク"], ["minccino", "チラーミィ"], ["cinccino", "チラチーノ"],
  ["gothita", "ゴチム"], ["gothorita", "ゴチミル"], ["gothitelle", "ゴチルゼル"],
  ["solosis", "ユニラン"], ["duosion", "ダブラン"], ["reuniclus", "ランクルス"],
  ["ducklett", "コアルヒー"], ["swanna", "スワンナ"], ["vanillite", "バニプッチ"],
  ["vanillish", "バニリッチ"], ["vanilluxe", "バイバニラ"], ["deerling", "シキジカ"],
  ["sawsbuck", "メブキジカ"], ["emolga", "エモンガ"], ["karrablast", "カブルモ"],
  ["escavalier", "シュバルゴ"], ["foongus", "タマゲタケ"], ["amoonguss", "モロバレル"],
  ["frillish", "プルリル"], ["jellicent", "ブルンゲル"], ["alomomola", "ママンボウ"],
  ["joltik", "バチュル"], ["galvantula", "デンチュラ"], ["ferroseed", "テッシード"],
  ["ferrothorn", "ナットレイ"], ["klink", "ギアル"], ["klang", "ギギアル"],
  ["klinklang", "ギギギアル"], ["tynamo", "シビシラス"], ["eelektrik", "シビビール"],
  ["eelektross", "シビルドン"], ["elgyem", "リグレー"], ["beheeyem", "オーベム"],
  ["litwick", "ヒトモシ"], ["lampent", "ランプラー"], ["chandelure", "シャンデラ"],
  ["axew", "キバゴ"], ["fraxure", "オノンド"], ["haxorus", "オノノクス"],
  ["cubchoo", "クマシュン"], ["beartic", "ツンベアー"], ["cryogonal", "フリージオ"],
  ["shelmet", "チョボマキ"], ["accelgor", "アギルダー"], ["stunfisk", "マッギョ"],
  ["mienfoo", "コジョフー"], ["mienshao", "コジョンド"], ["druddigon", "クリムガン"],
  ["golett", "ゴビット"], ["golurk", "ゴルーグ"], ["pawniard", "コマタナ"],
  ["bisharp", "キリキザン"], ["bouffalant", "バッフロン"], ["rufflet", "ワシボン"],
  ["braviary", "ウォーグル"], ["vullaby", "バルチャイ"], ["mandibuzz", "バルジーナ"],
  ["heatmor", "クイタラン"], ["durant", "アイアント"], ["deino", "モノズ"],
  ["zweilous", "ジヘッド"], ["hydreigon", "サザンドラ"], ["larvesta", "メラルバ"],
  ["volcarona", "ウルガモス"], ["cobalion", "コバルオン"], ["terrakion", "テラキオン"],
  ["virizion", "ビリジオン"], ["tornadus", "トルネロス"], ["thundurus", "ボルトロス"],
  ["reshiram", "レシラム"], ["zekrom", "ゼクロム"], ["landorus", "ランドロス"],
  ["kyurem", "キュレム"], ["keldeo", "ケルディオ"], ["meloetta", "メロエッタ"],
  ["genesect", "ゲノセクト"], ["chespin", "ハリマロン"], ["quilladin", "ハリボーグ"],
  ["chesnaught", "ブリガロン"], ["fennekin", "フォッコ"], ["braixen", "テールナー"],
  ["delphox", "マフォクシー"], ["froakie", "ケロマツ"], ["frogadier", "ゲコガシラ"],
  ["greninja", "ゲッコウガ"], ["bunnelby", "ホルビー"], ["diggersby", "ホルード"],
  ["fletchling", "ヤヤコマ"], ["fletchinder", "ヒノヤコマ"], ["talonflame", "ファイアロー"],
  ["scatterbug", "コフキムシ"], ["spewpa", "コフーライ"], ["vivillon", "ビビヨン"],
  ["litleo", "シシコ"], ["pyroar", "カエンジシ"], ["flabebe", "フラベベ"],
  ["floette", "フラエッテ"], ["florges", "フラージェス"], ["skiddo", "メェークル"],
  ["gogoat", "ゴーゴート"], ["pancham", "ヤンチャム"], ["pangoro", "ゴロンダ"],
  ["furfrou", "トリミアン"], ["espurr", "ニャスパー"], ["meowstic", "ニャオニクス"],
  ["honedge", "ヒトツキ"], ["doublade", "ニダンギル"], ["aegislash", "ギルガルド"],
  ["spritzee", "シュシュプ"], ["aromatisse", "フレフワン"], ["swirlix", "ペロッパフ"],
  ["slurpuff", "ペロリーム"], ["inkay", "マーイーカ"], ["malamar", "カラマネロ"],
  ["binacle", "カメテテ"], ["barbaracle", "ガメノデス"], ["skrelp", "クズモー"],
  ["dragalge", "ドラミドロ"], ["clauncher", "ウデッポウ"], ["clawitzer", "ブロスター"],
  ["helioptile", "エリキテル"], ["heliolisk", "エレザード"], ["tyrunt", "チゴラス"],
  ["tyrantrum", "ガチゴラス"], ["amaura", "アマルス"], ["aurorus", "アマルルガ"],
  ["sylveon", "ニンフィア"], ["hawlucha", "ルチャブル"], ["dedenne", "デデンネ"],
  ["carbink", "メレシー"], ["goomy", "ヌメラ"], ["sliggoo", "ヌメイル"],
  ["goodra", "ヌメルゴン"], ["klefki", "クレッフィ"], ["phantump", "ボクレー"],
  ["trevenant", "オーロット"], ["pumpkaboo", "バケッチャ"], ["gourgeist", "パンプジン"],
  ["bergmite", "カチコール"], ["avalugg", "クレベース"], ["noibat", "オンバット"],
  ["noivern", "オンバーン"], ["xerneas", "ゼルネアス"], ["yveltal", "イベルタル"],
  ["zygarde", "ジガルデ"], ["diancie", "ディアンシー"], ["hoopa", "フーパ"],
  ["volcanion", "ボルケニオン"], ["rowlet", "モクロー"], ["dartrix", "フクスロー"],
  ["decidueye", "ジュナイパー"], ["litten", "ニャビー"], ["torracat", "ニャヒート"],
  ["incineroar", "ガオガエン"], ["popplio", "アシマリ"], ["brionne", "オシャマリ"],
  ["primarina", "アシレーヌ"], ["pikipek", "ツツケラ"], ["trumbeak", "ケララッパ"],
  ["toucannon", "ドデカバシ"], ["yungoos", "ヤングース"], ["gumshoos", "デカグース"],
  ["grubbin", "アゴジムシ"], ["charjabug", "デンヂムシ"], ["vikavolt", "クワガノン"],
  ["crabrawler", "マケンカニ"], ["crabominable", "ケケンカニ"], ["oricorio", "オドリドリ"],
  ["cutiefly", "アブリー"], ["ribombee", "アブリボン"], ["rockruff", "イワンコ"],
  ["lycanroc", "ルガルガン"], ["wishiwashi", "ヨワシ"], ["mareanie", "ヒドイデ"],
  ["toxapex", "ドヒドイデ"], ["mudbray", "ドロバンコ"], ["mudsdale", "バンバドロ"],
  ["dewpider", "シズクモ"], ["araquanid", "オニシズクモ"], ["fomantis", "カリキリ"],
  ["lurantis", "ラランテス"], ["morelull", "ネマシュ"], ["shiinotic", "マシェード"],
  ["salandit", "ヤトウモリ"], ["salazzle", "エンニュート"], ["stufful", "ヌイコグマ"],
  ["bewear", "キテルグマ"], ["bounsweet", "アマカジ"], ["steenee", "アママイコ"],
  ["tsareena", "アマージョ"], ["comfey", "キュワワー"], ["oranguru", "ヤレユータン"],
  ["passimian", "ナゲツケサル"], ["wimpod", "コソクムシ"], ["golisopod", "グソクムシャ"],
  ["sandygast", "スナバァ"], ["palossand", "シロデスナ"], ["pyukumuku", "ナマコブシ"],
  ["type: null", "タイプ：ヌル"], ["silvally", "シルヴァディ"], ["minior", "メテノ"],
  ["komala", "ネッコアラ"], ["turtonator", "バクガメス"], ["togedemaru", "トゲデマル"],
  ["mimikyu", "ミミッキュ"], ["bruxish", "ハギギシリ"], ["drampa", "ジジーロン"],
  ["dhelmise", "ダダリン"], ["jangmo-o", "ジャラコ"], ["hakamo-o", "ジャランゴ"],
  ["kommo-o", "ジャラランガ"], ["tapu koko", "カプ・コケコ"], ["tapu lele", "カプ・テテフ"],
  ["tapu bulu", "カプ・ブルル"], ["tapu fini", "カプ・レヒレ"], ["cosmog", "コスモッグ"],
  ["cosmoem", "コスモウム"], ["solgaleo", "ソルガレオ"], ["lunala", "ルナアーラ"],
  ["nihilego", "ウツロイド"], ["buzzwole", "マッシブーン"], ["pheromosa", "フェローチェ"],
  ["xurkitree", "デンジュモク"], ["celesteela", "テッカグヤ"], ["kartana", "カミツルギ"],
  ["guzzlord", "アクジキング"], ["necrozma", "ネクロズマ"], ["magearna", "マギアナ"],
  ["marshadow", "マーシャドー"], ["poipole", "ベベノム"], ["naganadel", "アーゴヨン"],
  ["stakataka", "ツンデツンデ"], ["blacephalon", "ズガドーン"], ["zeraora", "ゼラオラ"],
  ["meltan", "メルタン"], ["melmetal", "メルメタル"], ["grookey", "サルノリ"],
  ["thwackey", "バチンキー"], ["rillaboom", "ゴリランダー"], ["scorbunny", "ヒバニー"],
  ["raboot", "ラビフット"], ["cinderace", "エースバーン"], ["sobble", "メッソン"],
  ["drizzile", "ジメレオン"], ["inteleon", "インテレオン"], ["skwovet", "ホシガリス"],
  ["greedent", "ヨクバリス"], ["rookidee", "ココガラ"], ["corvisquire", "アオガラス"],
  ["corviknight", "アーマーガア"], ["blipbug", "サッチムシ"], ["dottler", "レドームシ"],
  ["orbeetle", "イオルブ"], ["nickit", "クスネ"], ["thievul", "フォクスライ"],
  ["gossifleur", "ヒメンカ"], ["eldegoss", "ワタシラガ"], ["wooloo", "ウールー"],
  ["dubwool", "バイウールー"], ["chewtle", "カムカメ"], ["drednaw", "カジリガメ"],
  ["yamper", "ワンパチ"], ["boltund", "パルスワン"], ["rolycoly", "タンドン"],
  ["carkol", "トロッゴン"], ["coalossal", "セキタンザン"], ["applin", "カジッチュ"],
  ["flapple", "アップリュー"], ["appletun", "タルップル"], ["silicobra", "スナヘビ"],
  ["sandaconda", "サダイジャ"], ["cramorant", "ウッウ"], ["arrokuda", "サシカマス"],
  ["barraskewda", "カマスジョー"], ["toxel", "エレズン"], ["toxtricity", "ストリンダー"],
  ["sizzlipede", "ヤクデ"], ["centiskorch", "マルヤクデ"], ["clobbopus", "タタッコ"],
  ["grapploct", "オトスパス"], ["sinistea", "ヤバチャ"], ["polteageist", "ポットデス"],
  ["hatenna", "ミブリム"], ["hattrem", "テブリム"], ["hatterene", "ブリムオン"],
  ["impidimp", "ベロバー"], ["morgrem", "ギモー"], ["grimmsnarl", "オーロンゲ"],
  ["obstagoon", "タチフサグマ"], ["perrserker", "ニャイキング"], ["cursola", "サニゴーン"],
  ["sirfetch'd", "ネギガナイト"], ["mr. rime", "バリコオル"], ["runerigus", "デスバーン"],
  ["milcery", "マホミル"], ["alcremie", "マホイップ"], ["falinks", "タイレーツ"],
  ["pincurchin", "バチンウニ"], ["snom", "ユキハミ"], ["frosmoth", "モスノウ"],
  ["stonjourner", "イシヘンジン"], ["eiscue", "コオリッポ"], ["indeedee", "イエッサン"],
  ["morpeko", "モルペコ"], ["cufant", "ゾウドウ"], ["copperajah", "ダイオウドウ"],
  ["dracozolt", "パッチラゴン"], ["arctozolt", "パッチルドン"], ["dracovish", "ウオノラゴン"],
  ["arctovish", "ウオチルドン"], ["duraludon", "ジュラルドン"], ["dreepy", "ドラメシヤ"],
  ["drakloak", "ドロンチ"], ["dragapult", "ドラパルト"], ["zacian", "ザシアン"],
  ["zamazenta", "ザマゼンタ"], ["eternatus", "ムゲンダイナ"], ["kubfu", "ダクマ"],
  ["urshifu", "ウーラオス"], ["zarude", "ザルード"], ["regieleki", "レジエレキ"],
  ["regidrago", "レジドラゴ"], ["glastrier", "ブリザポス"], ["spectrier", "レイスポス"],
  ["calyrex", "バドレックス"], ["wyrdeer", "アヤシシ"], ["kleavor", "バサギリ"],
  ["ursaluna", "ガチグマ"], ["basculegion", "イダイトウ"], ["sneasler", "オオニューラ"],
  ["overqwil", "ハリーマン"], ["enamorus", "ラブトロス"], ["sprigatito", "ニャオハ"],
  ["floragato", "ニャローテ"], ["meowscarada", "マスカーニャ"], ["fuecoco", "ホゲータ"],
  ["crocalor", "アチゲータ"], ["skeledirge", "ラウドボーン"], ["quaxly", "クワッス"],
  ["quaxwell", "ウェルカモ"], ["quaquaval", "ウェーニバル"], ["lechonk", "グルトン"],
  ["oinkologne", "パフュートン"], ["tarountula", "タマンチュラ"], ["spidops", "ワナイダー"],
  ["nymble", "マメバッタ"], ["lokix", "エクスレッグ"], ["pawmi", "パモ"],
  ["pawmo", "パモット"], ["pawmot", "パーモット"], ["tandemaus", "ワッカネズミ"],
  ["maushold", "イッカネズミ"], ["fidough", "パピモッチ"], ["dachsbun", "バウッツェル"],
  ["smoliv", "ミニーブ"], ["dolliv", "オリーニョ"], ["arboliva", "オリーヴァ"],
  ["squawkabilly", "イキリンコ"], ["nacli", "コジオ"], ["naclstack", "ジオヅム"],
  ["garganacl", "キョジオーン"], ["charcadet", "カルボウ"], ["armarouge", "グレンアルマ"],
  ["ceruledge", "ソウブレイズ"], ["tadbulb", "ズピカ"], ["bellibolt", "ハラバリー"],
  ["wattrel", "カイデン"], ["kilowattrel", "タイカイデン"], ["maschiff", "オラチフ"],
  ["mabosstiff", "マフィティフ"], ["shroodle", "シルシュルー"], ["grafaiai", "タギングル"],
  ["bramblin", "アノクサ"], ["brambleghast", "アノホラグサ"], ["toedscool", "ノノクラゲ"],
  ["toedscruel", "リククラゲ"], ["klawf", "ガケガニ"], ["capsakid", "カプサイジ"],
  ["scovillain", "スコヴィラン"], ["rellor", "シガロコ"], ["rabsca", "ベラカス"],
  ["flittle", "ヒラヒナ"], ["espathra", "クエスパトラ"], ["tinkatink", "カヌチャン"],
  ["tinkatuff", "ナカヌチャン"], ["tinkaton", "デカヌチャン"], ["wiglett", "ウミディグダ"],
  ["wugtrio", "ウミトリオ"], ["bombirdier", "オトシドリ"], ["finizen", "ナミイルカ"],
  ["palafin", "イルカマン"], ["varoom", "ブロロン"], ["revavroom", "ブロロローム"],
  ["cyclizar", "モトトカゲ"], ["orthworm", "ミミズズ"], ["glimmet", "キラーメ"],
  ["glimmora", "キラフロル"], ["greavard", "ボチ"], ["houndstone", "ハカドッグ"],
  ["flamigo", "カラミンゴ"], ["cetoddle", "アルクジラ"], ["cetitan", "ハルクジラ"],
  ["veluza", "ミガルーサ"], ["dondozo", "ヘイラッシャ"], ["tatsugiri", "シャリタツ"],
  ["annihilape", "コノヨザル"], ["clodsire", "ドオー"], ["farigiraf", "リキキリン"],
  ["dudunsparce", "ノココッチ"], ["kingambit", "ドドゲザン"], ["great tusk", "イダイナキバ"],
  ["scream tail", "サケブシッポ"], ["brute bonnet", "アラブルタケ"], ["flutter mane", "ハバタクカミ"],
  ["slither wing", "チヲハウハネ"], ["sandy shocks", "スナノケガワ"], ["iron treads", "テツノワダチ"],
  ["iron bundle", "テツノツツミ"], ["iron hands", "テツノカイナ"], ["iron jugulis", "テツノコウベ"],
  ["iron moth", "テツノドクガ"], ["iron thorns", "テツノイバラ"], ["frigibax", "セビエ"],
  ["arctibax", "セゴール"], ["baxcalibur", "セグレイブ"], ["gimmighoul", "コレクレー"],
  ["gholdengo", "サーフゴー"], ["wo-chien", "チオンジェン"], ["chien-pao", "パオジアン"],
  ["ting-lu", "ディンルー"], ["chi-yu", "イーユイ"], ["roaring moon", "トドロクツキ"],
  ["iron valiant", "テツノブジン"], ["koraidon", "コライドン"], ["miraidon", "ミライドン"],
  ["walking wake", "ウネルミナモ"], ["iron leaves", "テツノイサハ"], ["dipplin", "カミッチュ"],
  ["poltchageist", "チャデス"], ["sinistcha", "ヤバソチャ"], ["okidogi", "イイネイヌ"],
  ["munkidori", "マシマシラ"], ["fezandipiti", "キチキギス"], ["ogerpon", "オーガポン"],
  ["archaludon", "ブリジュラス"], ["hydrapple", "カミツオロチ"], ["gouging fire", "ウガツホムラ"],
  ["raging bolt", "タケルライコ"], ["iron boulder", "テツノイワオ"], ["iron crown", "テツノカシラ"],
  ["terapagos", "テラパゴス"], ["pecharunt", "モモワロウ"],
]);

// Input names and titles are already case- and Unicode-normalized. Translate
// whole names only. Never match just the species, a substring or a set number.
const forms = new Map([
  ["mega ", "メガ"], ["radiant ", "かがやく"], ["origin forme ", "オリジン"],
  ["hisuian ", "ヒスイ"], ["alolan ", "アローラ"], ["galarian ", "ガラル"], ["paldean ", "パルデア"],
  ["team rocket's ", "ロケット団の"], ["n's ", "nの"], ["hop's ", "ホップの"], ["ethan's ", "ヒビキの"],
  ["misty's ", "カスミの"], ["lillie's ", "リーリエの"], ["iono's ", "ナンジャモの"], ["cynthia's ", "シロナの"],
]);
const special = new Map([
  ["mega charizard x", "メガリザードンX"], ["mega charizard y", "メガリザードンY"],
  ["flying pikachu", "そらをとぶピカチュウ"], ["surfing pikachu", "なみのりピカチュウ"],
  ["castform sunny form", "ポワルンたいようのすがた"],
  ["hearthflame mask ogerpon", "オーガポンかまどのめん"], ["wellspring mask ogerpon", "オーガポンいどのめん"],
  ["teal mask ogerpon", "オーガポンみどりのめん"], ["cornerstone mask ogerpon", "オーガポンいしずえのめん"],
]);
const trainers = new Map([
  ["red's challenge", "レッドの挑戦"], ["erika's hospitality", "エリカのおもてなし"],
  ["erika's invitation", "エリカの招待"], ["jasmine's gaze", "ミカンのまなざし"],
  ["friends in galar", "ガラルの仲間たち"], ["acerola's premonition", "アセロラの予感"],
  ["iono", "ナンジャモ"], ["bianca's devotion", "ベルのまごころ"],
  ["ultra ball", "ハイパーボール"], ["mystery garden", "ミステリーガーデン"], ["serena", "セレナ"], ["nemona", "ネモ"],
]);
function localizedName(name) {
  if (trainers.has(name)) return trainers.get(name);
  const suffix = / (ex|gx|v|vmax|vstar)$/.exec(name)?.[1] || "";
  const base = suffix ? name.slice(0, -suffix.length - 1) : name;
  if (suffix === "gx" && base.includes(" & ")) {
    const team = base.split(" & ");
    if (![2, 3].includes(team.length)) return null;
    const names = team.map(member => member.startsWith("mega ") && species.has(member.slice(5))
      ? "メガ" + species.get(member.slice(5)) : species.get(member));
    return names.every(Boolean) ? names.join("&") + suffix : null;
  }
  const direct = species.get(base) || special.get(base);
  if (direct) return direct + suffix;
  for (const [prefix, local] of forms) {
    if (!base.startsWith(prefix)) continue;
    const mon = species.get(base.slice(prefix.length));
    return mon ? local + mon + suffix : null;
  }
  return null;
}

let titles;
export function matchesJapanesePrinting(id, year, card, sale, setKey) {
  if (!titles) {
    titles = new Map();
    for (const [code, release, printed, ...names] of sets) {
      const record = { code:code.toLowerCase(), release, printed };
      for (const name of names) titles.set(setKey(name), record);
    }
  }
  const record = titles.get(sale.set);
  if (!record) return card.name === sale.name && card.set === sale.set;
  if (record.release !== year || titles.get(card.set) !== record) return false;
  const printed = card.number.split("/")[1] || sale.number.split("/")[1];
  if (printed && String(record.printed) !== printed) return false;
  const catalogCode = /^tcgdex:ja:([a-z0-9]+)-/i.exec(id)?.[1];
  if (catalogCode && catalogCode.toLowerCase() !== record.code) return false;
  if (card.name === sale.name) return true;
  // In Triplet Beat these three cards all depict Ghetsis. Other sets
  // feature different trainers under the same English title.
  if (record.code === "sv1a" && ["69", "95", "100"].includes(card.number.split("/")[0]) &&
      sale.name === "boss's orders" && card.name === "ボスの指令(ゲーチス)") return true;
  const expected = localizedName(sale.name);
  return !!expected && expected.normalize("NFKC").toLowerCase().replace(/\s/g, "") === card.name.replace(/\s/g, "");
}

// The English catalog uses CC001–CC025. The cards themselves retain the
// numbers from the original printings. Never map a CC number outside this set.
// https://www.pokemon.com/static-assets/content-assets/cms2-en-uk/pdf/trading-card-game/checklist/25th_web_cardlist_en.pdf
const classicNumbers = [
  "2/102", "4/102", "15/102", "73/102", "8/82", "15/82", "15/132", "24", "20/111", "66/64",
  "9/95", "86/109", "88/92", "93/101", "17/17", "15/106", "109/111", "145/147", "107/123",
  "113/114", "114/114", "54/99", "97/146", "76/108", "60/145",
];
export function classicCollectionNumber(id, set, number) {
  const entry = /^cc0(\d\d)(?:\/25)?$/.exec(number);
  if (!entry || set !== "celebrations classic collection" ||
      String(id).toLowerCase() !== "tcgdex:en:cel25cc-cc0" + entry[1]) return number;
  return classicNumbers[Number(entry[1]) - 1] || number;
}

// A label may use the parent expansion for a separately numbered gallery.
// Require the printed prefix, correct release, range and both denominators.
// Catalog codes, counts and release years checked against TCGdex /v2/en/sets.
const galleries = new Map([
  ["crown zenith", ["swsh12.5gg", "gg", "galarian gallery", 70, 2023]],
  ["brilliant stars", ["swsh9tg", "tg", "trainer gallery", 30, 2022]],
  ["astral radiance", ["swsh10tg", "tg", "trainer gallery", 30, 2022]],
  ["lost origin", ["swsh11tg", "tg", "trainer gallery", 30, 2022]],
  ["silver tempest", ["swsh12tg", "tg", "trainer gallery", 30, 2022]],
  ["hidden fates", ["sma", "sv", "shiny vault", 94, 2019]],
  ["shining fates", ["swsh4.5sv", "sv", "shiny vault", 122, 2021]],
]);
const expansions = new Map([
  ["sandstorm", ["ex2", 2003, 100]], ["team magma vs team aqua", ["ex4", 2004, 95]],
  ["hidden legends", ["ex5", 2004, 101]], ["firered & leafgreen", ["ex6", 2004, 112]],
  ["team rocket returns", ["ex7", 2004, 109]], ["deoxys", ["ex8", 2005, 107]],
  ["emerald", ["ex9", 2005, 106]], ["unseen forces", ["ex10", 2005, 115]],
  ["delta species", ["ex11", 2005, 113]], ["legend maker", ["ex12", 2006, 92]],
  ["holon phantoms", ["ex13", 2006, 110]], ["crystal guardians", ["ex14", 2006, 100]],
  ["dragon frontiers", ["ex15", 2006, 101]], ["power keepers", ["ex16", 2007, 108]],
  ["unleashed", ["hgss2", 2010, 95]], ["triumphant", ["hgss4", 2010, 102]],
]);
// Some scanned English EX cards omit the small δ. Require all three
// identifiers to agree before resolving that specific omission.
export function matchesDeltaCard(id, set, number, printed) {
  const expansion = expansions.get(set.replace(/^ex /, ""));
  if (!expansion) return false;
  const [code, , total] = expansion;
  if (!/^ex1[1-5]$/.test(code) || !/^\d+\/\d+$/.test(number) || number !== printed) return false;
  const [slot, count] = number.split("/");
  return Number(count) === total && id === "tcgdex:en:" + code + "-" + slot;
}

export function guideGallery(id, set, local, printed) {
  const gallery = galleries.get(set);
  if (!gallery) return false;
  const [code, prefix, suffix, total] = gallery;
  if (id != null && typeof id !== "string") return false;
  const match = /^(tg|gg|sv)(\d+)\/(?:\1)?(\d+)$/i.exec(printed);
  return local === set + " " + suffix && match?.[1].toLowerCase() === prefix &&
    Number(match[3]) === total && Number(match[2]) > 0 && Number(match[2]) <= total &&
    (!id?.startsWith("tcgdex:") || id.toLowerCase() === "tcgdex:en:" + code + "-" + prefix + match[2]);
}

export function sameEnglishTitle(a, b) {
  const normalize = name => name.replace(/-(ex|gx)$/, " $1").replace(/^([^/]+)\/([^/]+) gx$/, "$1 & $2 gx");
  return normalize(a) === normalize(b);
}

export function matchesEnglishPrinting(id, year, card, sale) {
  const [num, total, ...other] = card.number.split("/");
  const [, printed, ...extra] = sale.number.split("/");
  if (other.length || extra.length) return false;
  const code = /^tcgdex:en:([a-z0-9.]+)-/i.exec(id)?.[1].toLowerCase();
  const galleryNumber = /^(tg|gg|sv)(\d+)$/.exec(num);
  if (galleryNumber) {
    const root = sale.set.replace(/ (?:galarian gallery|trainer gallery|shiny vault)$/, "");
    const gallery = galleries.get(root);
    if (gallery) {
      const [setId, prefix, suffix, count, release] = gallery;
      const titles = [root, root + " " + suffix];
      return year === release && (!code || code === setId) && prefix === galleryNumber[1] &&
        +galleryNumber[2] >= 1 && +galleryNumber[2] <= count &&
        [total, printed].every(n => !n || n === String(count) || n === prefix + count) &&
        titles.includes(card.set) && titles.includes(sale.set) && sameEnglishTitle(card.name, sale.name);
    }
  }
  if (total && printed && total !== printed) return false;
  const root = sale.set.replace(/^(?:ex |heartgold & soulsilver )/, "");
  const expansion = expansions.get(root);
  if (expansion) {
    const [setId, release, count] = expansion;
    const names = [root, (setId.startsWith("ex") ? "ex " : "heartgold & soulsilver ") + root];
    if (year !== release || (code && code !== setId) || !names.includes(card.set) || !names.includes(sale.set) ||
        ![total, printed].every(n => !n || n === String(count))) return false;
    if (["ex11","ex13","ex14","ex15"].includes(setId) && card.name === sale.name + " δ") return true;
  } else if (card.set !== sale.set) return false;
  if (sale.set === "celebrations classic collection") {
    if (year !== 2021 || (code && code !== "cel25cc")) return false;
    const index = /^tcgdex:en:cel25cc-cc0(\d\d)$/i.exec(id);
    if (code === "cel25cc" && (!index || classicNumbers[Number(index[1]) - 1] !== card.number)) return false;
    if (num === "24" && /^_+'s pikachu$/.test(card.name) && sale.name === "birthday pikachu") return true;
  }
  if (sale.set === "rebel clash" && year === 2020 && ["154", "189", "200"].includes(num) &&
      (!code || code === "swsh2") && card.name === "boss's orders (giovanni)" && sale.name === "boss's orders") return true;
  return sameEnglishTitle(card.name, sale.name);
}

// Variant-specific product IDs from the pinned CardCorpus catalog, CC BY 4.0.
// A product can share name, number and finish with a much less expensive copy.
// Receipt catalog tests check every entry against the reviewed snapshot.
const products = new Map();
function addProducts(kind, ids) {
  for (const id of ids) products.set(String(id), kind);
}
addProducts("cosmos-holo", [
  85074, 148387, 478252, 520725, 520727, 602840, 602867, 654638, 654639,
  654644, 654646, 654647, 654704, 654775, 654776,
]);
addProducts("cosmos-holo-pokemon-day-2026-stamp", [673358]);
addProducts("holo-journey-together-stamp", [623594]);
addProducts("holo-mega-evolution-stamp", [654703]);
addProducts("holo-pokemon-center-stamp", [
  490725, 490730, 500264, 512036, 517270, 526655, 526657, 535953, 543947,
  543949, 573720, 578812, 594468, 610757, 625182, 635468, 644834, 644836,
]);
addProducts("holo-pokemon-day-2025-stamp", [621114]);
addProducts("holo-prismatic-evolutions-stamp", [618089, 618090, 618093, 618095, 618101, 618104, 618107, 618108, 618119]);
addProducts("holo-staff-prerelease", [
  512506, 513423, 513425, 513427, 513429, 515202, 515203, 522648, 522649,
  522650, 527563, 527564, 548308, 548309, 548310, 548311, 548552, 548553,
  548554, 548555, 563315, 563316, 563317, 563318, 580334, 580335, 580336,
  580337, 607013, 607014, 607015, 607016, 624472, 624482, 624484, 624485,
]);
addProducts("non-holo-charizard-36-silhouette-stamp", [219065]);
addProducts("non-holo-pikachu-15-silhouette-stamp", [219155]);
addProducts("non-holo-seven-eleven-stamp", [586503]);
addProducts("reverse-holo-obsidian-flames-stamp", [528230]);
addProducts("reverse-holo-pokemon-day-2026-stamp", [678169]);
addProducts("unlimited-holo-prerelease", [123445]);

export function marketProduct(id) {
  return products.get(String(id));
}
