/* ============================================================
   Minecraft AI · Control Deck — data.js
   Pixel-art icon engine + vanilla-accurate game data:
   items, crafting recipes, smelting, fuels, enchantments,
   mobs, villager trades, automation jobs, advancements.
   ============================================================ */
(() => {
  "use strict";
  const MC = (window.MC = window.MC || {});
  const DATA = (MC.DATA = {});

  /* ==========================================================
     1. PIXEL ICON ENGINE
     Every icon = 8 rows × 8 chars; chars map to hex colors.
     ========================================================== */
  const T = {}; // icon templates: key -> {r:[8 rows], c:{char:color}}

  function def(key, rows, colors) {
    if (rows.length !== 8 || rows.some(r => r.length !== 8)) {
      throw new Error("Bad icon rows for " + key);
    }
    T[key] = { r: rows, c: colors };
  }

  /* ---- reusable color sets ---- */
  const WOOD_H = { H: "#9c7b4a", h: "#b8945f" };
  const STONE_H = { H: "#8a8a8a", h: "#a6a6a6" };
  const IRON_H = { H: "#d0d5dd", h: "#eef1f5" };
  const DIA_H = { H: "#3ed6c3", h: "#7ff5e8" };
  const GOLD_H = { H: "#f2c53d", h: "#fbe38a" };
  const LEATH_H = { H: "#a0643c", h: "#c07a4a" };
  const STICK_C = { S: "#8a6a3a" };
  const GUARD_C = { G: "#4a3d2e" };

  /* ---- generic shapes ---- */
  function toolRows(kind) {
    return {
      pickaxe: [".HHHHHH.", "HH....HH", "......S.", ".....S..", "....S...", "...S....", "..S.....", ".S......"],
      axe:     [".HHH....", "HHHHH...", "HHHS....", "....S...", ".....S..", "......S.", ".......S", "........"],
      shovel:  ["...HHH..", "...HHH..", "...hHH..", "....S...", "....S...", "....S...", "....S...", "....S..."],
      sword:   ["....hH..", "....hH..", "....hH..", "....hH..", "....hH..", "..GGGG..", "....SS..", "....SS.."],
    }[kind];
  }
  function regTool(key, kind, pal) {
    def(key, toolRows(kind), { ...pal, ...STICK_C, ...GUARD_C });
  }
  function armorRows(slot) {
    return {
      helmet:     ["........", "..HHHH..", ".HHHHHH.", ".HH..HH.", ".HHHHHH.", ".HHHHHH.", "........", "........"],
      chestplate: [".HH..HH.", ".HHHHHH.", ".HHHHHH.", ".HHHHHH.", ".HHHHHH.", ".HHHHHH.", ".HHHHHH.", "........"],
      leggings:   [".HHHHHH.", ".HHHHHH.", ".HH..HH.", ".HH..HH.", ".HH..HH.", ".HH..HH.", ".HH..HH.", "........"],
      boots:      ["........", "........", ".HH..HH.", ".HH..HH.", ".HH..HH.", "HHH..HHH", "........", "........"],
    }[slot];
  }
  function regArmor(key, slot, base, light) {
    def(key, armorRows(slot), { H: base, h: light });
  }

  const SPECK = ["ABBAABBA", "BAABBAAB", "AABABBAA", "ABBAABAB", "BAABAABB", "ABABBABA", "BABAABAB", "AABBABAA"];
  function speckle(key, a, b) { def(key, SPECK, { A: a, B: b }); }

  const BLOB = ["..AAA...", ".AAAAA..", "AAALAAA.", "ALAAAAA.", "AAAAAAAD", "AAAAAAD.", ".AAADD..", "..ADD..."];
  function blob(key, base, light, dark) { def(key, BLOB, { A: base, L: light, D: dark }); }

  const GEM = ["........", "..LLLL..", ".LBBLBD.", "LBBBBBBD", ".BBBBBD.", "..BBDD..", "...BD...", "........"];
  function gem(key, base, light, dark) { def(key, GEM, { B: base, L: light, D: dark }); }

  const INGOT = ["........", "........", "........", "..LLLL..", ".LBBBBL.", "BBBBBBBB", "BDDDDDD.", "........"];
  function ingot(key, base, light, dark) { def(key, INGOT, { B: base, L: light, D: dark }); }

  const CUBE = ["LLLLLLLL", "LBBBBBBB", "LBBBBBBB", "LBBBBBBB", "LBBBBBBB", "LBBBBBBB", "DDDDDDDD", "........"];
  function cube(key, base, light, dark) { def(key, CUBE, { B: base, L: light, D: dark }); }

  function ore(key, gemBase, gemLight) {
    const rows = SPECK.map(r => r.split(""));
    const paint = [[1, 1], [2, 1], [1, 2], [4, 3], [5, 3], [5, 4], [2, 5], [3, 5], [6, 6], [6, 5]];
    paint.forEach(([x, y], i) => { rows[y][x] = i % 3 === 0 ? "g" : "G"; });
    def(key, rows.map(r => r.join("")), { A: "#7f8790", B: "#6a727b", G: gemBase, g: gemLight });
  }

  const PLANK_ROWS = ["AAAAAAAA", "AAAAAAAA", "CBBBBBBB", "BBBBBBBB", "AAAAAAAA", "AAAAAAAA", "BBBBBBBC", "BBBBBBBB"];
  const LOG_ROWS = ["ABBABBAB", "BABBABBA", "ABBABBAB", "BABBABBA", "ABBABBAB", "BABBABBA", "ABBABBAB", "BABBABBA"];
  const DOTS = ["........", "..D..D..", ".D..D...", "...D..D.", ".D..D..D", "..D..D..", "........", "........"];
  const STICK_ROWS = [".....CC.", "....CC..", "...CC...", "..CC....", ".CC.....", "CC......", "C.......", "........"];
  const ROD_ROWS = [".....CC.", "....CD..", "...CD...", "..CD....", ".CD.....", "CD......", "D.......", "........"];
  const DRUM = ["....BBB.", "...BBBB.", "..BBBB..", ".BBBB...", "WBBB....", "WWB.....", "WW......", "........"];
  const MEAT = ["........", ".MMMMMM.", "MMMLLMMM", "MMMLLMMM", "MMMMMMMM", ".MMMMMM.", "........", "........"];
  const FISH = ["........", ".....DD.", ".BBBB.D.", "BLLBBBD.", "BBBBBBD.", ".BBBB.D.", ".....DD.", "........"];
  const FACE_HEART = [".RR..RR.", "RRRRRRRR", "RRRRRRRR", ".RRRRRR.", "..RRRR..", "...RR...", "........", "........"];
  const BUBBLE = ["..BBB...", ".B...B..", "B.....B.", "B.....B.", ".B...B..", "..BBB...", "........", "........"];

  /* ---- faces ---- */
  function face(key, skin, hair, eyeW, eyeI, nose, mouth) {
    def(key, [
      "HHHHHHHH",
      "HHHHHHHH",
      "HSSSSSSH",
      "SSSSSSSS",
      "SWBMMBWS",
      "SSSMMSSS",
      "SSSDDSSS",
      "SSSSSSSS",
    ], { S: skin, H: hair, W: eyeW, B: eyeI, M: nose, D: mouth });
  }

  /* ---- block & material icons ---- */
  def("oak_planks", PLANK_ROWS, { A: "#b8945f", B: "#9c7b4a", C: "#7a5c34" });
  def("oak_log", LOG_ROWS, { A: "#6b4d2e", B: "#4e3620" });
  def("crafting_table", ["AAADAAAD", "AAAAAAAA", "AAADAAAD", "DDDDDDDD", "BBBBBBBB", "BEBBBEBB", "BBBBBBBB", "BBBBBBBB"], { A: "#b8945f", B: "#9c7b4a", D: "#5f4423", E: "#6e5228" });
  def("furnace", ["TTTTTTTT", "TTTTTTTT", "TDDDDDDT", "TDDDDDDT", "TDDFFDDT", "TDYFFYDT", "TTTTTTTT", "TTTTTTTT"], { T: "#7f8790", D: "#3a3f46", F: "#ff9430", Y: "#ffd23e" });
  def("chest", ["WWWWWWWW", "WWWWWWWW", "DDDDDDDD", "WWWLLWWW", "WWWLLWWW", "WWWWWWWW", "WWWWWWWW", "WWWWWWWW"], { W: "#a5793f", D: "#6b4a22", L: "#d9b13d" });
  def("tnt", ["RRRRRRRR", "RDRRRRDR", "WWWWWWWW", "WDWWDWWW", "WWWWWWWW", "RRRRRRRR", "RDRRRRDR", "RRRRRRRR"], { R: "#d0342c", D: "#8e1f1a", W: "#e8e2d8" });
  def("bed", ["WWRRRRRR", "WWRRRRRR", "WWRRRRRR", "BBBBBBBB", "B......B", "B......B", "........", "........"], { W: "#e8e2d8", R: "#c23a3a", B: "#8a5c34" });
  def("oak_door", [".BBBBB..", ".BBDBB..", ".BBDBB..", ".BBBBB..", ".BBBBB..", ".BBBLB..", ".BBBBB..", ".BBBBB.."], { B: "#9c7b4a", D: "#5f4423", L: "#d9b13d" });
  def("ladder", [".S....S.", ".S....S.", ".SSSSSS.", ".S....S.", ".S....S.", ".SSSSSS.", ".S....S.", ".S....S."], { S: "#9c7b4a" });
  def("boat", ["........", "........", ".BBBBBB.", "BBBBBBBB", "BBBBBBBB", ".BBBBBB.", "..BBBB..", "........"], { B: "#9c7b4a" });
  def("book", ["RRRRRRRW", "RRRRRRRW", "RGGGGGRW", "RGGGGGRW", "RRRRRRRW", "RRRRRRRW", "........", "........"], { R: "#a3402f", G: "#d9b13d", W: "#efe9dc" });
  def("enchanted_book", ["PPPPPPPW", "PPPPPPPW", "PYYYYYPW", "PYYYYYPW", "PPPPPPPW", "PPPPPPPW", "........", "........"], { P: "#7d4cb0", Y: "#ffd23e", W: "#efe9dc" });
  def("glass", ["GGGGGGGG", "G......G", "G.L....G", "G..L...G", "G...L..G", "G....L.G", "G......G", "GGGGGGGG"], { G: "#cfe8ef", L: "#ffffff" });
  def("torch", ["...FY...", "...FF...", "...SS...", "...SS...", "...SS...", "...SS...", "...SS...", "........"], { F: "#ff9430", Y: "#ffd23e", S: "#8a6a3a" });
  def("bucket", ["B......B", "B......B", ".BBBBBB.", ".B....B.", ".B....B.", ".BBBBBB.", "........", "........"], { B: "#b6bcc4" });
  def("water_bucket", ["B......B", "B......B", ".BCCCCB.", ".BCCCCB.", ".BCCCCB.", ".BBBBBB.", "........", "........"], { B: "#b6bcc4", C: "#3e8fe0" });
  def("lava_bucket", ["B......B", "B......B", ".BCCCCB.", ".BCCCCB.", ".BCCCCB.", ".BBBBBB.", "........", "........"], { B: "#b6bcc4", C: "#ff7a1f" });
  def("compass", ["..SSSS..", ".SWWWWS.", "SWWRRWWS", "SWWRRWWS", "SWWWWWWS", ".SWWWWS.", "..SSSS..", "........"], { S: "#9aa2ad", W: "#e8e2d8", R: "#d0342c" });
  def("clock", ["..GGGG..", ".GWWWWG.", "GWWWWRWG", "GWWWWRWG", "GWWWWWWG", ".GWWWWG.", "..GGGG..", "........"], { G: "#d9b13d", W: "#efe9dc", R: "#8a5c34" });

  speckle("dirt", "#96694a", "#7a5636");
  speckle("grass_block_side", "#96694a", "#7a5636");
  speckle("sand", "#dbc98f", "#c4b174");
  speckle("stone", "#8f949b", "#767c84");
  speckle("netherrack", "#7d3b36", "#5e2a27");
  speckle("bedrock", "#4a5058", "#33383f");
  speckle("wool", "#e9e4da", "#d5cfc2");
  def("grass_block", ["GGGGGGGG", "GgGGgGGg", "GDGDDGDG", "AADAADAA", "DAADAADA", "AADAADAA", "DAADAADA", "AADAADAA"], { G: "#6fae44", g: "#58923a", A: "#96694a", D: "#7a5636" });
  def("cobblestone", ["MLAMLAMA", "AMLAMAML", "LAMAALAM", "MALAMLMA", "AMLMAALA", "LAMAAMLA", "MALAMLAM", "ALAMALAM"], { A: "#7f8790", L: "#a6adb5", M: "#5f666e" });
  def("obsidian", BLOB, { A: "#241a3d", L: "#3b2b60", D: "#140d24" });

  ore("coal_ore", "#2b2b2e", "#1d1d21");
  ore("iron_ore", "#d8a878", "#e8c49a");
  ore("gold_ore", "#f2c53d", "#fbe38a");
  ore("diamond_ore", "#3ed6c3", "#7ff5e8");
  ore("lapis_ore", "#2a52c0", "#4a74dd");
  ore("redstone_ore", "#d0342c", "#ff5c50");
  ore("emerald_ore", "#17c964", "#4ae89a");

  blob("coal", "#2b2b2e", "#3d3d42", "#1d1d21");
  blob("raw_iron", "#c9986e", "#e0b58a", "#a5764c");
  blob("raw_gold", "#e0b53a", "#f2cf5e", "#b8922a");
  blob("potato", "#c9a26e", "#e0bc8a", "#a5804c");
  blob("baked_potato", "#9c7444", "#b8905a", "#7d5c34");
  blob("ender_pearl", "#1f7a72", "#2fa89c", "#134f4a");
  blob("slime_ball", "#6fce54", "#8fe376", "#4aa338");
  blob("flint", "#3d4148", "#565c66", "#26292e");

  gem("diamond", "#3ed6c3", "#7ff5e8", "#1fa595");
  gem("emerald", "#17c964", "#4ae89a", "#0d9c4a");
  gem("lapis_lazuli", "#2a52c0", "#4a74dd", "#1a3a94");
  gem("amethyst_shard", "#9a5ce0", "#b98cff", "#7a3ec0");
  ingot("iron_ingot", "#d0d5dd", "#eef1f5", "#9aa2ad");
  ingot("gold_ingot", "#f2c53d", "#fbe38a", "#c29a1e");
  ingot("copper_ingot", "#c97a4a", "#e09a6a", "#9a5c34");
  ingot("netherite_ingot", "#4a3d3d", "#6a5a5a", "#302828");
  cube("iron_block", "#d0d5dd", "#eef1f5", "#9aa2ad");
  cube("gold_block", "#f2c53d", "#fbe38a", "#c29a1e");
  cube("diamond_block", "#3ed6c3", "#7ff5e8", "#1fa595");
  cube("emerald_block", "#17c964", "#4ae89a", "#0d9c4a");

  def("stick", STICK_ROWS, { C: "#8a6a3a" });
  def("blaze_rod", ROD_ROWS, { C: "#ffb02e", D: "#e88a1a" });
  def("bone", ["WW..WW..", "WWWWWWW.", ".WWWWW..", ".WWWWW..", ".WWWWW..", "WWWWWWW.", "WW..WW..", "........"], { W: "#efe9dc" });
  def("feather", ["......W.", ".....WW.", "....WW..", "...WWW..", "..WWW...", ".WWW....", ".W......", "........"], { W: "#f4f1ea" });
  def("string", ["....W...", "...W....", "...W....", "....W...", "....W...", "...W....", "..W.....", "........"], { W: "#e8e2d8" });
  def("gunpowder", DOTS, { D: "#5a5a5e" });
  def("redstone", DOTS, { D: "#e03028" });
  def("glowstone_dust", DOTS, { D: "#ffd23e" });
  def("wheat_seeds", DOTS, { D: "#5fae3c" });
  def("sugar_cane", ["..G..G..", "..G..G..", "..d..d..", "..G..G..", "..G..G..", "..d..d..", "..G..G..", "..G..G.."], { G: "#7dc850", d: "#5a9e3a" });
  def("paper", ["WWWWWWWW", "WDDWWDDW", "WWWWWWWW", "WDDWDDWW", "WWWWWWWW", "WWWWWWWW", "........", "........"], { W: "#f4f1ea", D: "#b0a89a" });
  def("wheat", ["..YYYY..", "..YYYY..", "..YYYY..", "..YYYY..", "..YYYY..", "...YY...", "...YY...", "........"], { Y: "#d9b13d" });
  def("leather", ["LLLLLLLL", "LDDLLDDL", "LLLLLLLL", "LLDLLLDL", "LLLLLLLL", "LDDLLDDL", "LLLLLLLL", "LLLLLLLL"], { L: "#a0643c", D: "#8a522e" });
  def("apple", ["....S...", "..RRRR..", ".RLRRRR.", ".RRRRRR.", ".RRRRRR.", ".RRRRRR.", "..RRRR..", "........"], { R: "#d0342c", L: "#ff8a80", S: "#5a9e3a" });
  def("golden_apple", ["....S...", "..GGGG..", ".GLGGGG.", ".GGGGGG.", ".GGGGGG.", ".GGGGGG.", "..GGGG..", "........"], { G: "#f2c53d", L: "#fbe38a", S: "#5a9e3a" });
  def("bread", ["........", ".BBBBBB.", "BBDBBDBB", "BBBBBBBB", "BBDBBDBB", ".BBBBBB.", "........", "........"], { B: "#c68e4e", D: "#9a6c34" });
  def("carrot", [".....GG.", "....GG..", "...CC...", "..CC....", ".CC.....", "CC......", "........", "........"], { C: "#e8821e", G: "#5fae3c" });
  def("rotten_flesh", MEAT, { M: "#7a9448", L: "#95ad5e" });
  def("steak", MEAT, { M: "#8a4b2d", L: "#a86a42" });
  def("raw_beef", MEAT, { M: "#c45a5a", L: "#e07a7a" });
  def("cooked_porkchop", MEAT, { M: "#c98a5e", L: "#e0a878" });
  def("raw_porkchop", MEAT, { M: "#e08a8a", L: "#f2a8a8" });
  def("cooked_chicken", DRUM, { B: "#c98a4e", W: "#efe9dc" });
  def("raw_chicken", DRUM, { B: "#e0b0a0", W: "#f4d8cc" });
  def("cod", FISH, { B: "#9a7c52", L: "#c0a06a", D: "#7a6238" });
  def("cooked_cod", FISH, { B: "#c9a05e", L: "#e0bc80", D: "#a07c40" });
  def("salmon", FISH, { B: "#d06a5a", L: "#e8907e", D: "#a84c40" });
  def("cooked_salmon", FISH, { B: "#c97a4e", L: "#e0a070", D: "#a05c34" });
  def("arrow", ["....H...", "...HHH..", "....S...", "....S...", "....S...", "....S...", "..FFFF..", "..FF...."], { H: "#9aa2ad", S: "#8a6a3a", F: "#e8e2d8" });
  def("bow", ["...CC..F", "..C....F", ".C.....F", ".C.....F", ".C.....F", "..C....F", "...CC..F", ".......F"], { C: "#8a6a3a", F: "#e8e2d8" });
  def("fire", ["........", "....F...", "...FF...", "..FFFF..", ".FFFFFF.", ".FYYFFF.", "..FYFF..", "........"], { F: "#ff7a1f", Y: "#ffd23e" });
  def("bubble", BUBBLE, { B: "#6ab8f2" });
  def("heart_full", FACE_HEART, { R: "#e03040" });
  def("heart_half", [".RR..KK.", "RRRRKKKK", "RRRRKKKK", ".RRRKKK.", "..RRKK..", "...RK...", "........", "........"], { R: "#e03040", K: "#3a3f46" });
  def("heart_empty", FACE_HEART, { R: "#3a3f46" });
  def("food_full", DRUM, { B: "#a3522e", W: "#e8e2d8" });
  def("food_empty", DRUM, { B: "#3a3f46", W: "#2a2e34" });
  def("armor_icon", armorRows("chestplate"), { H: "#b6bcc4", h: "#dfe4ea" });
  def("rune", ["..Y..Y..", ".Y.YY.Y.", "..YYYY..", ".YYYYYY.", "..YYYY..", ".Y.YY.Y.", "..Y..Y..", "........"], { Y: "#57dd8a" });

  face("face_steve", "#b58a68", "#4a2f1d", "#ffffff", "#5a63d8", "#8a5c3c", "#7a4f31");
  face("face_alex", "#e0b28a", "#c46a1e", "#ffffff", "#4a9440", "#9a6c4a", "#7a5434");
  face("face_bot_blue", "#c9a882", "#3d5af1", "#ffffff", "#38b6ff", "#8a5c3c", "#7a4f31");
  face("face_bot_red", "#b58a68", "#c0392b", "#ffffff", "#38b6ff", "#8a5c3c", "#7a4f31");
  face("face_bot_purple", "#e0b28a", "#8a4cbf", "#ffffff", "#38b6ff", "#9a6c4a", "#7a5434");
  face("face_bot_teal", "#c9a882", "#1a9e8f", "#ffffff", "#38b6ff", "#8a5c3c", "#7a4f31");
  face("face_p1", "#b58a68", "#2a2a2a", "#ffffff", "#5a63d8", "#8a5c3c", "#7a4f31");
  face("face_p2", "#e0b28a", "#6a4a2a", "#ffffff", "#4a9440", "#9a6c4a", "#7a5434");
  face("face_p3", "#c9a882", "#e0c020", "#ffffff", "#38b6ff", "#8a5c3c", "#7a4f31");
  face("face_p4", "#b58a68", "#1a1a1a", "#ffffff", "#c0392b", "#8a5c3c", "#7a4f31");
  face("face_p5", "#e0b28a", "#d8d8d8", "#ffffff", "#5a63d8", "#9a6c4a", "#7a5434");
  // mobs override eye layout with custom rows below
  def("mob_zombie", ["HHHHHHHH", "HHHHHHHH", "HSSSSSSH", "SSSSSSSS", "SBBNNBBS", "SSSNNSSS", "SSSDDSSS", "SSSSSSSS"], { S: "#5c8f47", H: "#3d6b2e", B: "#1d1d21", N: "#35592a", D: "#26421f" });
  def("mob_skeleton", ["SSSSSSSS", "SSSSSSSS", "SSSSSSSS", "SSSSSSSS", "SSBSSBSS", "SSSSSSSS", "SDSDSDSS", "SSSSSSSS"], { S: "#d8d8d0", B: "#3a3a3a", D: "#8a8a82" });
  def("mob_creeper", ["GSGGSGGS", "GBBGGGBB", "GBBGGGBB", "GGGDDGGG", "GGDDDDGG", "GGDDDDGG", "GGDDDDGG", "GSGGSGGS"], { G: "#61b53f", S: "#4a9433", B: "#101410", D: "#101410" });
  def("mob_spider", ["KKKKKKKK", "KKKKKKKK", "KRRKKRRK", "KRKKKKRK", "KKKKKKKK", "KKKKKKKK", "KDKKKKDK", "KKKKKKKK"], { K: "#2a1e1e", R: "#c22b2b", D: "#161010" });
  def("mob_enderman", ["KKKKKKKK", "KKKKKKKK", "KPPPPPPK", "KKKKKKKK", "KKKKKKKK", "KKKKKKKK", "KKKKKKKK", "KKKKKKKK"], { K: "#161616", P: "#cc78e8" });
  def("mob_slime", ["SSSSSSSS", "SIIIIIIS", "SIIIIIIS", "SIBIIBIS", "SIIIIIIS", "SIIDDIIS", "SIIIIIIS", "SSSSSSSS"], { S: "#6fce54", I: "#58a83e", B: "#1d1d21", D: "#2e6e26" });
  def("villager", ["SSSSSSSS", "SDDSSDDS", "SSSMMSSS", "SSSMMSSS", "SSSMMSSS", "SEESSEES", "SSSSSSSS", "SSSSSSSS"], { S: "#bd8b72", D: "#7a5434", M: "#a06c50", E: "#3d6b2e" });

  regTool("wooden_pickaxe", "pickaxe", WOOD_H);
  regTool("stone_pickaxe", "pickaxe", STONE_H);
  regTool("iron_pickaxe", "pickaxe", IRON_H);
  regTool("diamond_pickaxe", "pickaxe", DIA_H);
  regTool("gold_pickaxe", "pickaxe", GOLD_H);
  regTool("wooden_axe", "axe", WOOD_H);
  regTool("stone_axe", "axe", STONE_H);
  regTool("iron_axe", "axe", IRON_H);
  regTool("diamond_axe", "axe", DIA_H);
  regTool("gold_axe", "axe", GOLD_H);
  regTool("wooden_shovel", "shovel", WOOD_H);
  regTool("stone_shovel", "shovel", STONE_H);
  regTool("iron_shovel", "shovel", IRON_H);
  regTool("diamond_shovel", "shovel", DIA_H);
  regTool("gold_shovel", "shovel", GOLD_H);
  regTool("wooden_sword", "sword", WOOD_H);
  regTool("stone_sword", "sword", STONE_H);
  regTool("iron_sword", "sword", IRON_H);
  regTool("diamond_sword", "sword", DIA_H);
  regTool("gold_sword", "sword", GOLD_H);

  regArmor("leather_helmet", "helmet", "#a0643c", "#c07a4a");
  regArmor("leather_chestplate", "chestplate", "#a0643c", "#c07a4a");
  regArmor("leather_leggings", "leggings", "#a0643c", "#c07a4a");
  regArmor("leather_boots", "boots", "#a0643c", "#c07a4a");
  regArmor("iron_helmet", "helmet", "#d0d5dd", "#eef1f5");
  regArmor("iron_chestplate", "chestplate", "#d0d5dd", "#eef1f5");
  regArmor("iron_leggings", "leggings", "#d0d5dd", "#eef1f5");
  regArmor("iron_boots", "boots", "#d0d5dd", "#eef1f5");
  regArmor("diamond_helmet", "helmet", "#3ed6c3", "#7ff5e8");
  regArmor("diamond_chestplate", "chestplate", "#3ed6c3", "#7ff5e8");
  regArmor("diamond_leggings", "leggings", "#3ed6c3", "#7ff5e8");
  regArmor("diamond_boots", "boots", "#3ed6c3", "#7ff5e8");

  /* ---- icon renderer (cached ImageData, one canvas per instance) ---- */
  const iconCache = {};
  function makeImgData(defKey) {
    const d = T[defKey];
    if (!d) return null;
    const cv = document.createElement("canvas");
    cv.width = 8; cv.height = 8;
    const ctx = cv.getContext("2d");
    d.r.forEach((row, y) => {
      for (let x = 0; x < 8; x++) {
        const col = d.c[row[x]];
        if (!col) continue;
        ctx.fillStyle = col;
        ctx.fillRect(x, y, 1, 1);
      }
    });
    return ctx.getImageData(0, 0, 8, 8);
  }
  MC.iconEl = function (key, cls) {
    if (!iconCache[key]) iconCache[key] = makeImgData(key);
    const cv = document.createElement("canvas");
    cv.width = 8; cv.height = 8;
    cv.className = "px " + (cls || "");
    if (iconCache[key]) cv.getContext("2d").putImageData(iconCache[key], 0, 0);
    cv.dataset.icon = key;
    return cv;
  };

  /* ==========================================================
     2. ITEM DATABASE
     ========================================================== */
  const ITEMS = {};
  function item(id, name, opts) {
    ITEMS[id] = { id, name, stack: 64, cat: "material", ...opts };
  }

  // blocks
  item("oak_log", "Oak Log", { cat: "block", icon: "oak_log", fuel: 1.5 });
  item("oak_planks", "Oak Planks", { cat: "block", icon: "oak_planks", fuel: 1.5 });
  item("crafting_table", "Crafting Table", { cat: "block", icon: "crafting_table", fuel: 1.5 });
  item("furnace", "Furnace", { cat: "block", icon: "furnace" });
  item("chest", "Chest", { cat: "block", icon: "chest", fuel: 1.5 });
  item("torch", "Torch", { cat: "block", icon: "torch" });
  item("cobblestone", "Cobblestone", { cat: "block", icon: "cobblestone", smeltTo: "stone" });
  item("stone", "Stone", { cat: "block", icon: "stone" });
  item("dirt", "Dirt", { cat: "block", icon: "dirt" });
  item("grass_block", "Grass Block", { cat: "block", icon: "grass_block" });
  item("sand", "Sand", { cat: "block", icon: "sand", smeltTo: "glass" });
  item("glass", "Glass", { cat: "block", icon: "glass" });
  item("gravel", "Gravel", { cat: "block", icon: "cobblestone" });
  item("obsidian", "Obsidian", { cat: "block", icon: "obsidian" });
  item("netherrack", "Netherrack", { cat: "block", icon: "netherrack" });
  item("coal_ore", "Coal Ore", { cat: "block", icon: "coal_ore" });
  item("iron_ore", "Iron Ore", { cat: "block", icon: "iron_ore", smeltTo: "iron_ingot", smeltXp: 2 });
  item("gold_ore", "Gold Ore", { cat: "block", icon: "gold_ore", smeltTo: "gold_ingot", smeltXp: 2 });
  item("diamond_ore", "Diamond Ore", { cat: "block", icon: "diamond_ore" });
  item("lapis_ore", "Lapis Ore", { cat: "block", icon: "lapis_ore" });
  item("wool", "White Wool", { cat: "block", icon: "wool" });
  item("bed", "Bed", { cat: "block", icon: "bed", stack: 1 });
  item("oak_door", "Oak Door", { cat: "block", icon: "oak_door" });
  item("oak_fence", "Oak Fence", { cat: "block", icon: "ladder" });
  item("ladder", "Ladder", { cat: "block", icon: "ladder", fuel: 1.5 });
  item("boat", "Oak Boat", { cat: "misc", icon: "boat", stack: 1 });
  item("bookshelf", "Bookshelf", { cat: "block", icon: "oak_planks", fuel: 1.5 });
  item("enchanting_table", "Enchanting Table", { cat: "block", icon: "enchanted_book", stack: 1 });
  item("tnt", "TNT", { cat: "block", icon: "tnt" });
  item("oak_sapling", "Oak Sapling", { cat: "block", icon: "grass_block" });
  item("sugar_cane", "Sugar Cane", { cat: "block", icon: "sugar_cane" });

  // materials
  item("stick", "Stick", { icon: "stick", fuel: 0.5 });
  item("coal", "Coal", { icon: "coal", fuel: 8 });
  item("raw_iron", "Raw Iron", { icon: "raw_iron", smeltTo: "iron_ingot", smeltXp: 2 });
  item("raw_gold", "Raw Gold", { icon: "raw_gold", smeltTo: "gold_ingot", smeltXp: 2 });
  item("iron_ingot", "Iron Ingot", { icon: "iron_ingot" });
  item("gold_ingot", "Gold Ingot", { icon: "gold_ingot" });
  item("diamond", "Diamond", { icon: "diamond" });
  item("emerald", "Emerald", { icon: "emerald" });
  item("lapis_lazuli", "Lapis Lazuli", { icon: "lapis_lazuli" });
  item("redstone", "Redstone Dust", { icon: "redstone" });
  item("glowstone_dust", "Glowstone Dust", { icon: "glowstone_dust" });
  item("gunpowder", "Gunpowder", { icon: "gunpowder" });
  item("string", "String", { icon: "string" });
  item("feather", "Feather", { icon: "feather" });
  item("flint", "Flint", { icon: "flint" });
  item("bone", "Bone", { icon: "bone" });
  item("ender_pearl", "Ender Pearl", { icon: "ender_pearl", stack: 16 });
  item("slime_ball", "Slimeball", { icon: "slime_ball" });
  item("blaze_rod", "Blaze Rod", { icon: "blaze_rod", fuel: 12 });
  item("leather", "Leather", { icon: "leather" });
  item("paper", "Paper", { icon: "paper" });
  item("book", "Book", { icon: "book" });
  item("enchanted_book", "Enchanted Book", { icon: "enchanted_book", stack: 1 });
  item("wheat", "Wheat", { icon: "wheat" });
  item("wheat_seeds", "Wheat Seeds", { icon: "wheat_seeds" });
  item("bucket", "Bucket", { icon: "bucket", stack: 1 });
  item("water_bucket", "Water Bucket", { icon: "water_bucket", stack: 1 });
  item("lava_bucket", "Lava Bucket", { icon: "lava_bucket", stack: 1, fuel: 100 });
  item("compass", "Compass", { icon: "compass", stack: 1, cat: "misc" });
  item("clock", "Clock", { icon: "clock", stack: 1, cat: "misc" });

  // storage blocks
  item("iron_block", "Block of Iron", { cat: "block", icon: "iron_block" });
  item("gold_block", "Block of Gold", { cat: "block", icon: "gold_block" });
  item("diamond_block", "Block of Diamond", { cat: "block", icon: "diamond_block" });
  item("emerald_block", "Block of Emerald", { cat: "block", icon: "emerald_block" });

  // food
  const FOODS = [
    ["apple", "Apple", 4], ["bread", "Bread", 5], ["golden_apple", "Golden Apple", 4],
    ["porkchop", "Raw Porkchop", 3, "cooked_porkchop"], ["cooked_porkchop", "Cooked Porkchop", 8],
    ["beef", "Raw Beef", 3, "steak"], ["steak", "Steak", 8],
    ["chicken", "Raw Chicken", 2, "cooked_chicken"], ["cooked_chicken", "Cooked Chicken", 6],
    ["cod", "Raw Cod", 2, "cooked_cod"], ["cooked_cod", "Cooked Cod", 5],
    ["salmon", "Raw Salmon", 2, "cooked_salmon"], ["cooked_salmon", "Cooked Salmon", 6],
    ["carrot", "Carrot", 3], ["potato", "Potato", 1, "baked_potato"], ["baked_potato", "Baked Potato", 5],
    ["rotten_flesh", "Rotten Flesh", 4],
  ];
  const FOOD_ICONS = { apple: "apple", golden_apple: "golden_apple", bread: "bread", carrot: "carrot", potato: "potato", baked_potato: "baked_potato", rotten_flesh: "rotten_flesh", porkchop: "raw_porkchop", beef: "raw_beef", chicken: "raw_chicken" };
  FOODS.forEach(([id, name, food, cookTo]) => {
    item(id, name, {
      cat: "food", food,
      icon: FOOD_ICONS[id] || id,
      smeltTo: cookTo || null,
      smeltXp: cookTo ? 1 : 0,
    });
  });

  // tools & weapons (durability + damage per vanilla-ish values)
  const MATS = {
    wooden: { name: "Wooden", dur: 59, sword: 4, axe: 7, pickaxe: 2, shovel: 2, pal: WOOD_H, tier: 1 },
    stone: { name: "Stone", dur: 131, sword: 5, axe: 9, pickaxe: 3, shovel: 3, pal: STONE_H, tier: 2 },
    iron: { name: "Iron", dur: 250, sword: 6, axe: 9, pickaxe: 4, shovel: 4, pal: IRON_H, tier: 3 },
    gold: { name: "Golden", dur: 32, sword: 4, axe: 7, pickaxe: 2, shovel: 2, pal: GOLD_H, tier: 2 },
    diamond: { name: "Diamond", dur: 1561, sword: 7, axe: 9, pickaxe: 5, shovel: 5, pal: DIA_H, tier: 4 },
  };
  const KINDS = ["pickaxe", "axe", "shovel", "sword"];
  Object.entries(MATS).forEach(([mat, m]) => {
    KINDS.forEach(kind => {
      const id = `${mat}_${kind}`;
      item(id, `${m.name} ${kind[0].toUpperCase() + kind.slice(1)}`, {
        cat: kind === "sword" ? "weapon" : "tool",
        icon: id, stack: 1, dur: m.dur, maxDur: m.dur, dmg: m[kind], tier: m.tier,
        enchCat: kind,
      });
    });
  });
  item("bow", "Bow", { cat: "weapon", icon: "bow", stack: 1, dur: 384, maxDur: 384, dmg: 5, enchCat: "bow" });
  item("arrow", "Arrow", { cat: "misc", icon: "arrow" });

  // armor
  const ARMOR_MATS = {
    leather: { name: "Leather", dur: [55, 80, 75, 65], pts: [1, 3, 2, 1] },
    iron: { name: "Iron", dur: [165, 240, 225, 195], pts: [2, 6, 5, 2] },
    diamond: { name: "Diamond", dur: [363, 528, 495, 429], pts: [3, 8, 6, 3] },
  };
  const SLOTS = ["helmet", "chestplate", "leggings", "boots"];
  Object.entries(ARMOR_MATS).forEach(([mat, m]) => {
    SLOTS.forEach((slot, i) => {
      const id = `${mat}_${slot}`;
      item(id, `${m.name} ${slot[0].toUpperCase() + slot.slice(1)}`, {
        cat: "armor", icon: id, stack: 1, dur: m.dur[i], maxDur: m.dur[i],
        armorSlot: i, armorPts: m.pts[i], enchCat: slot, tier: mat === "diamond" ? 4 : mat === "iron" ? 3 : 2,
      });
    });
  });

  DATA.ITEMS = ITEMS;

  /* ==========================================================
     3. CRAFTING RECIPES (vanilla shapes)
     ========================================================== */
  const RECIPES = [];
  function R(outId, outCount, body, cat) {
    RECIPES.push({ out: { id: outId, count: outCount }, ...body, cat });
  }
  // materials
  R("oak_planks", 4, { shapeless: ["oak_log"] }, "Materials");
  R("stick", 4, { shape: [["oak_planks"], ["oak_planks"]] }, "Materials");
  R("torch", 4, { shape: [["coal"], ["stick"]] }, "Materials");
  R("wool", 1, { shape: [["string", "string"], ["string", "string"]] }, "Materials");
  R("paper", 3, { shape: [["sugar_cane", "sugar_cane", "sugar_cane"]] }, "Materials");
  R("book", 1, { shapeless: ["paper", "paper", "paper", "leather"] }, "Materials");
  // blocks
  R("crafting_table", 1, { shape: [["oak_planks", "oak_planks"], ["oak_planks", "oak_planks"]] }, "Blocks");
  R("furnace", 1, { shape: [["cobblestone", "cobblestone", "cobblestone"], ["cobblestone", null, "cobblestone"], ["cobblestone", "cobblestone", "cobblestone"]] }, "Blocks");
  R("chest", 1, { shape: [["oak_planks", "oak_planks", "oak_planks"], ["oak_planks", null, "oak_planks"], ["oak_planks", "oak_planks", "oak_planks"]] }, "Blocks");
  R("ladder", 3, { shape: [["stick", null, "stick"], ["stick", "stick", "stick"], ["stick", null, "stick"]] }, "Blocks");
  R("oak_fence", 3, { shape: [["oak_planks", "stick", "oak_planks"], ["oak_planks", "stick", "oak_planks"]] }, "Blocks");
  R("oak_door", 3, { shape: [["oak_planks", "oak_planks"], ["oak_planks", "oak_planks"], ["oak_planks", "oak_planks"]] }, "Blocks");
  R("boat", 1, { shape: [["oak_planks", null, "oak_planks"], ["oak_planks", "oak_planks", "oak_planks"]] }, "Blocks");
  R("bed", 1, { shape: [["wool", "wool", "wool"], ["oak_planks", "oak_planks", "oak_planks"]] }, "Blocks");
  R("bookshelf", 1, { shape: [["oak_planks", "oak_planks", "oak_planks"], ["book", "book", "book"], ["oak_planks", "oak_planks", "oak_planks"]] }, "Blocks");
  R("enchanting_table", 1, { shape: [[null, "book", null], ["diamond", "obsidian", "diamond"], ["obsidian", "obsidian", "obsidian"]] }, "Blocks");
  R("tnt", 1, { shape: [["gunpowder", "sand", "gunpowder"], ["sand", "gunpowder", "sand"], ["gunpowder", "sand", "gunpowder"]] }, "Blocks");
  // tools
  [["wooden", "oak_planks"], ["stone", "cobblestone"], ["iron", "iron_ingot"], ["gold", "gold_ingot"], ["diamond", "diamond"]].forEach(([mat, mId]) => {
    R(`${mat}_pickaxe`, 1, { shape: [[mId, mId, mId], [null, "stick", null], [null, "stick", null]] }, "Tools");
    R(`${mat}_axe`, 1, { shape: [[mId, mId], [mId, "stick"], [null, "stick"]] }, "Tools");
    R(`${mat}_shovel`, 1, { shape: [[mId], ["stick"], ["stick"]] }, "Tools");
    R(`${mat}_sword`, 1, { shape: [[mId], [mId], ["stick"]] }, "Tools");
  });
  // combat
  R("bow", 1, { shape: [[null, "stick", "string"], ["stick", null, "string"], [null, "stick", "string"]] }, "Weapons");
  R("arrow", 4, { shape: [["flint"], ["stick"], ["feather"]] }, "Weapons");
  [["wooden", "oak_planks"], ["stone", "cobblestone"], ["iron", "iron_ingot"], ["gold", "gold_ingot"], ["diamond", "diamond"]].forEach(([mat, mId]) => {
    R(`${mat}_sword`, 1, { shape: [[mId], [mId], ["stick"]] }, "Weapons");
  });
  // food
  R("bread", 1, { shape: [["wheat", "wheat", "wheat"]] }, "Food");
  R("golden_apple", 1, { shape: [["gold_ingot", "gold_ingot", "gold_ingot"], ["gold_ingot", "apple", "gold_ingot"], ["gold_ingot", "gold_ingot", "gold_ingot"]] }, "Food");
  // storage & misc
  R("bucket", 1, { shape: [["iron_ingot", null, "iron_ingot"], [null, "iron_ingot", null]] }, "Storage");
  R("compass", 1, { shape: [[null, "iron_ingot", null], ["iron_ingot", "redstone", "iron_ingot"], [null, "iron_ingot", null]] }, "Storage");
  R("clock", 1, { shape: [[null, "gold_ingot", null], ["gold_ingot", "redstone", "gold_ingot"], [null, "gold_ingot", null]] }, "Storage");
  R("iron_block", 1, { shape: Array.from({ length: 3 }, () => ["iron_ingot", "iron_ingot", "iron_ingot"]) }, "Storage");
  R("gold_block", 1, { shape: Array.from({ length: 3 }, () => ["gold_ingot", "gold_ingot", "gold_ingot"]) }, "Storage");
  R("diamond_block", 1, { shape: Array.from({ length: 3 }, () => ["diamond", "diamond", "diamond"]) }, "Storage");
  R("emerald_block", 1, { shape: Array.from({ length: 3 }, () => ["emerald", "emerald", "emerald"]) }, "Storage");
  R("iron_ingot", 9, { shapeless: ["iron_block"] }, "Storage");
  R("gold_ingot", 9, { shapeless: ["gold_block"] }, "Storage");
  R("diamond", 9, { shapeless: ["diamond_block"] }, "Storage");
  R("emerald", 9, { shapeless: ["emerald_block"] }, "Storage");
  DATA.RECIPES = RECIPES;

  /* ---- smelting & fuel ---- */
  DATA.SMELT_XP = { default: 0 };
  ITEMS["iron_ore"].smeltXp = 2; ITEMS["gold_ore"].smeltXp = 2;
  ITEMS["raw_iron"].smeltXp = 2; ITEMS["raw_gold"].smeltXp = 2;

  /* ==========================================================
     4. ENCHANTMENTS
     ========================================================== */
  const ALL_TOOLS = ["pickaxe", "axe", "shovel", "sword"];
  const ALL_ARMOR = ["helmet", "chestplate", "leggings", "boots"];
  const ENCHANTS = [
    { id: "sharpness", name: "Sharpness", max: 5, for: ["sword", "axe"] },
    { id: "efficiency", name: "Efficiency", max: 5, for: ["pickaxe", "axe", "shovel"] },
    { id: "fortune", name: "Fortune", max: 3, for: ["pickaxe", "shovel"] },
    { id: "silk_touch", name: "Silk Touch", max: 1, for: ["pickaxe", "shovel"] },
    { id: "knockback", name: "Knockback", max: 2, for: ["sword"] },
    { id: "looting", name: "Looting", max: 3, for: ["sword"] },
    { id: "fire_aspect", name: "Fire Aspect", max: 2, for: ["sword"] },
    { id: "power", name: "Power", max: 5, for: ["bow"] },
    { id: "punch", name: "Punch", max: 2, for: ["bow"] },
    { id: "flame", name: "Flame", max: 1, for: ["bow"] },
    { id: "infinity", name: "Infinity", max: 1, for: ["bow"] },
    { id: "protection", name: "Protection", max: 4, for: ALL_ARMOR },
    { id: "feather_falling", name: "Feather Falling", max: 4, for: ["boots"] },
    { id: "thorns", name: "Thorns", max: 3, for: ALL_ARMOR },
    { id: "respiration", name: "Respiration", max: 3, for: ["helmet"] },
    { id: "aqua_affinity", name: "Aqua Affinity", max: 1, for: ["helmet"] },
    { id: "depth_strider", name: "Depth Strider", max: 3, for: ["boots"] },
    { id: "unbreaking", name: "Unbreaking", max: 3, for: [...ALL_TOOLS, "bow", ...ALL_ARMOR] },
    { id: "mending", name: "Mending", max: 1, for: [...ALL_TOOLS, "bow", ...ALL_ARMOR] },
  ];
  DATA.ENCHANTS = ENCHANTS;
  const ROMAN = ["", "I", "II", "III", "IV", "V"];
  DATA.roman = n => ROMAN[n] || String(n);

  /* ==========================================================
     5. MOBS
     ========================================================== */
  const MOBS = [
    { id: "zombie", name: "Zombie", hp: 20, dmg: 3, face: "mob_zombie", burns: true, xp: 5,
      drops: [{ id: "rotten_flesh", min: 1, max: 2, p: 1 }] },
    { id: "skeleton", name: "Skeleton", hp: 20, dmg: 3, face: "mob_skeleton", burns: true, xp: 5,
      drops: [{ id: "bone", min: 0, max: 2, p: 1 }, { id: "arrow", min: 0, max: 2, p: 0.7 }] },
    { id: "creeper", name: "Creeper", hp: 20, dmg: 0, face: "mob_creeper", fuse: true, xp: 5,
      drops: [{ id: "gunpowder", min: 1, max: 2, p: 1 }] },
    { id: "spider", name: "Spider", hp: 16, dmg: 2, face: "mob_spider", neutralDay: true, xp: 5,
      drops: [{ id: "string", min: 0, max: 2, p: 1 }] },
    { id: "enderman", name: "Enderman", hp: 40, dmg: 7, face: "mob_enderman", neutral: true, teleports: true, xp: 5,
      drops: [{ id: "ender_pearl", min: 0, max: 1, p: 0.6 }] },
    { id: "slime", name: "Slime", hp: 16, dmg: 2, face: "mob_slime", xp: 4,
      drops: [{ id: "slime_ball", min: 1, max: 3, p: 1 }] },
    { id: "blaze", name: "Blaze", hp: 20, dmg: 6, face: "mob_blaze", xp: 10,
      drops: [{ id: "blaze_rod", min: 0, max: 1, p: 0.5 }] },
    { id: "zombie_piglin", name: "Zombie Piglin", hp: 20, dmg: 5, face: "mob_piglin", neutral: true, xp: 5,
      drops: [{ id: "gold_ingot", min: 0, max: 1, p: 0.3 }, { id: "rotten_flesh", min: 1, max: 1, p: 1 }] },
  ];
  def("mob_blaze", ["........", "..Y..Y..", ".YYDDYY.", ".YDDDDY.", "..YDDY..", ".Y....Y.", "........", "........"], { Y: "#ffb02e", D: "#e8641a" });
  def("mob_piglin", ["PPPPPPPP", "PFFFFFFP", "PFNNNNFP", "PFDNDFDP", "PFFFFFFP", "PPFDDFPP", "PPPPPPPP", "PPPPPPPP"], { P: "#5c4a3d", F: "#e0a878", N: "#c9885e", D: "#7a4f31" });
  DATA.MOBS = MOBS;

  /* ==========================================================
     6. AUTOMATION JOBS
     ========================================================== */
  const JOBS = [
    {
      id: "strip_mine", name: "Strip Mine", glyph: "⛏", every: 5,
      desc: "Digs long tunnels at the target Y-level, collects every ore it passes.",
      cfg: { key: "Y-level", opts: [["-59", "Y −59 · diamonds, redstone"], ["-16", "Y −16 · iron & gold"], ["32", "Y 32 · coal country"]] },
      drops: {
        "-59": [["stone", 40], ["coal", 16], ["raw_iron", 14], ["redstone", 8], ["raw_gold", 5], ["diamond", 6], ["lapis_lazuli", 3], ["emerald", 1], ["flint", 2]],
        "-16": [["stone", 46], ["coal", 18], ["raw_iron", 18], ["raw_gold", 8], ["lapis_lazuli", 4], ["diamond", 2], ["flint", 2]],
        "32": [["stone", 52], ["coal", 30], ["raw_iron", 12], ["redstone", 3], ["flint", 3]],
      },
      flavor: ["Hit a gravel pocket.", "Torch placed — the dark can stay.", "Narrow cave branch sealed off.", "Ore vein spotted.", "Water drip nearby — careful."],
    },
    {
      id: "branch_mine", name: "Branch Mine", glyph: "⛭", every: 6,
      desc: "Organized branch layout every 3 blocks — maximum coverage, fewer wasted picks.",
      cfg: { key: "Y-level", opts: [["-59", "Y −59 · diamond hunting"], ["-16", "Y −16 · iron & gold"]] },
      drops: {
        "-59": [["stone", 28], ["coal", 12], ["raw_iron", 16], ["diamond", 7], ["redstone", 7], ["raw_gold", 5], ["lapis_lazuli", 3], ["flint", 1]],
        "-16": [["stone", 34], ["coal", 16], ["raw_iron", 22], ["raw_gold", 10], ["lapis_lazuli", 5], ["diamond", 3]],
      },
      flavor: ["Branch 7 cleared.", "Found an abandoned mineshaft.", "Chest looted: nice.", "Placing torches every 8 blocks."],
    },
    {
      id: "farm", name: "Crop Farm", glyph: "❋", every: 6,
      desc: "Harvests fully-grown crops and replants seeds automatically.",
      cfg: { key: "Crop", opts: [["wheat", "Wheat field"], ["carrot", "Carrot patch"], ["potato", "Potato patch"]] },
      drops: {
        wheat: [["wheat", 60], ["wheat_seeds", 40]],
        carrot: [["carrot", 82], ["wheat_seeds", 0]],
        potato: [["potato", 80], ["wheat_seeds", 0]],
      },
      flavor: ["Irrigation channel checked.", "Crops at full growth — harvesting.", "Bonemeal would help here."],
    },
    {
      id: "tree_farm", name: "Tree Farm", glyph: "♣", every: 6,
      desc: "Fells oak trees and replants saplings — sustainable wood supply.",
      drops: [["oak_log", 74], ["oak_sapling", 16], ["apple", 5], ["stick", 5]],
      flavor: ["Canopy trimmed.", "Sapling replanted.", "Bees nearby — leaving them alone."],
    },
    {
      id: "fishing", name: "AFK Fishing", glyph: "≈", every: 5,
      desc: "Casts at the dock, catches fish, treasure and the occasional boot.",
      drops: [["cod", 46], ["salmon", 22], ["string", 8], ["bone", 6], ["leather", 6], ["enchanted_book", 3], ["stick", 5], ["rotten_flesh", 4]],
      flavor: ["Bobber twitching…", "Reeling in…", "Splash! Nice catch.", "Treasure hooked!"],
    },
    {
      id: "mob_grinder", name: "Mob Grinder", glyph: "⚔", every: 6,
      desc: "AFKs at the dark-room farm and collects the drop chute output.",
      drops: [["rotten_flesh", 30], ["bone", 20], ["arrow", 16], ["gunpowder", 12], ["string", 12], ["redstone", 5], ["iron_ingot", 5]],
      flavor: ["Wave collected from the chute.", "Spawner room swept.", "Hopper full — sorted."],
    },
    {
      id: "builder", name: "Auto Builder", glyph: "⌂", every: 7,
      desc: "Constructs structures from materials already in the inventory.",
      cfg: { key: "Blueprint", opts: [["cottage", "Starter cottage · 64 planks"], ["bridge", "Canyon bridge · 48 planks"], ["watchtower", "Cobble watchtower · 64 cobblestone"]] },
      needs: {
        cottage: { oak_planks: 64 },
        bridge: { oak_planks: 48 },
        watchtower: { cobblestone: 64 },
      },
      drops: null,
      flavor: ["Walls going up.", "Roof frame next.", "Door fitted.", "Torch mounted inside."],
    },
    {
      id: "explore", name: "Explorer", glyph: "✈", every: 7,
      desc: "Wanders the overworld, maps biomes and pins discoveries as waypoints.",
      drops: null,
      flavor: [],
    },
  ];
  DATA.JOBS = JOBS;

  /* ==========================================================
     7. VILLAGER TRADES
     ========================================================== */
  const VILLAGERS = [
    { id: "farmer", name: "Farmer Tom", face: "villager", profession: "Farmer",
      trades: [
        { give: { wheat: 20 }, get: { emerald: 1 }, uses: 10 },
        { give: { emerald: 1 }, get: { bread: 6 }, uses: 12 },
        { give: { emerald: 1 }, get: { apple: 4 }, uses: 12 },
      ] },
    { id: "butcher", name: "Butcher Bill", face: "villager", profession: "Butcher",
      trades: [
        { give: { emerald: 1 }, get: { cooked_chicken: 8 }, uses: 12 },
        { give: { emerald: 2 }, get: { steak: 6 }, uses: 12 },
        { give: { chicken: 14 }, get: { emerald: 1 }, uses: 10 },
      ] },
    { id: "toolsmith", name: "Toolsworth", face: "villager", profession: "Toolsmith",
      trades: [
        { give: { coal: 15 }, get: { emerald: 1 }, uses: 12 },
        { give: { emerald: 4 }, get: { iron_pickaxe: 1 }, uses: 8 },
        { give: { emerald: 12 }, get: { diamond: 1 }, uses: 6 },
      ] },
    { id: "armorer", name: "Armorer Ada", face: "villager", profession: "Armorer",
      trades: [
        { give: { iron_ingot: 9 }, get: { emerald: 1 }, uses: 10 },
        { give: { emerald: 5 }, get: { iron_helmet: 1 }, uses: 8 },
        { give: { emerald: 9 }, get: { iron_chestplate: 1 }, uses: 8 },
      ] },
    { id: "cleric", name: "Cleric Cora", face: "villager", profession: "Cleric",
      trades: [
        { give: { rotten_flesh: 8 }, get: { emerald: 1 }, uses: 12 },
        { give: { emerald: 1 }, get: { redstone: 2 }, uses: 12 },
        { give: { emerald: 1 }, get: { lapis_lazuli: 2 }, uses: 12 },
      ] },
    { id: "librarian", name: "Librarian Lin", face: "villager", profession: "Librarian",
      trades: [
        { give: { paper: 18 }, get: { emerald: 1 }, uses: 10 },
        { give: { book: 2 }, get: { emerald: 1 }, uses: 10 },
        { give: { emerald: 5 }, get: { enchanted_book: 1 }, uses: 6 },
      ] },
  ];
  DATA.VILLAGERS = VILLAGERS;

  /* ==========================================================
     8. ADVANCEMENTS
     ========================================================== */
  const ADVANCEMENTS = [
    { id: "taking_inventory", name: "Taking Inventory", hint: "Open the Inventory view", icon: "▤" },
    { id: "getting_wood", name: "Getting Wood", hint: "Pick up a log", icon: "♣" },
    { id: "benchmarking", name: "Benchmarking", hint: "Craft a crafting table", icon: "⚒" },
    { id: "time_to_mine", name: "Time to Mine!", hint: "Craft a wooden pickaxe", icon: "⛏" },
    { id: "upgrade", name: "Getting an Upgrade", hint: "Craft a stone pickaxe", icon: "⛭" },
    { id: "hot_topic", name: "Hot Topic", hint: "Craft a furnace", icon: "♨" },
    { id: "hardware", name: "Acquire Hardware", hint: "Smelt an iron ingot", icon: "▣" },
    { id: "diamonds", name: "DIAMONDS!", hint: "Pick up a diamond", icon: "◆" },
    { id: "enchanter", name: "Enchanter", hint: "Enchant an item", icon: "✧" },
    { id: "monster_hunter", name: "Monster Hunter", hint: "Kill a hostile mob", icon: "⚔" },
    { id: "trader", name: "Local Trader", hint: "Complete a villager trade", icon: "⇄" },
    { id: "deeper", name: "We Need to Go Deeper", hint: "Travel to the Nether", icon: "⬇" },
  ];
  DATA.ADVANCEMENTS = ADVANCEMENTS;

  /* ==========================================================
     9. WORLD DATA
     ========================================================== */
  DATA.BIOMES = ["plains", "forest", "birch forest", "dark forest", "taiga", "swamp", "jungle", "desert", "savanna", "badlands", "beach", "river", "ocean", "snowy plains", "mountain meadow"];
  DATA.STRUCTURES = ["village", "desert pyramid", "jungle temple", "witch hut", "ocean monument", "ruined portal", "mineshaft", "stronghold", "igloo", "ancient city"];
  DATA.GAMERULES = [
    ["keepInventory", true, "Keep items when you die"],
    ["doDaylightCycle", true, "Sun & moon move"],
    ["doWeatherCycle", true, "Weather changes"],
    ["doMobSpawning", true, "Hostile mobs spawn"],
    ["mobGriefing", true, "Creepers & endermen damage terrain"],
    ["naturalRegeneration", true, "Health regenerates from food"],
  ];
  DATA.COMMANDS_HELP = [
    ["/help", "list every command the deck understands"],
    ["/time set <day|noon|night|midnight|N>", "set the world clock (vanilla)"],
    ["/gamemode <survival|creative|adventure|spectator>", "switch game mode (vanilla)"],
    ["/tp <x> <y> <z>", "teleport, ~ supported (vanilla)"],
    ["/give <item> [count]", "grant items, e.g. /give diamond 64 (vanilla)"],
    ["/weather <clear|rain|thunder>", "set the weather (vanilla)"],
    ["/summon <mob>", "spawn a mob nearby (vanilla)"],
    ["/kill @e", "remove all nearby mobs (vanilla)"],
    ["/heal", "deck shortcut — restore full health"],
    ["/feed", "deck shortcut — restore full hunger"],
    ["/sleep", "deck shortcut — skip to morning"],
    ["/xp add <n> [levels|points]", "grant experience (vanilla)"],
    ["/difficulty <peaceful|easy|normal|hard>", "set world difficulty (vanilla)"],
    ["/gamerule <rule> <true|false>", "toggle a game rule (vanilla)"],
    ["/locate <structure>", "print the nearest structure (vanilla)"],
    ["/seed", "print the world seed (vanilla)"],
    ["/clear", "empty the whole inventory (vanilla)"],
  ];

  DATA.SPAWN_ITEMS = [
    ["diamond_sword", 1], ["steak", 16], ["oak_planks", 32], ["cobblestone", 48],
    ["coal", 12], ["iron_ingot", 8], ["torch", 16], ["bread", 8],
    ["iron_pickaxe", 1], ["iron_axe", 1], ["water_bucket", 1], ["oak_log", 16],
    ["wool", 8], ["ladder", 16],
  ];

  DATA.CHEAP_TIPS = [
    "Torches stop hostile mobs spawning in a 9-block radius.",
    "Diamonds generate most around Y −59 — check your Y with the Explorer.",
    "A creeper fuse lasts 1.5 s: hit it and back off.",
    "Zombies and skeletons burn at sunrise. Endermen don't.",
    "Iron golems guard villages; villagers trade renewable gear.",
    "Sneak (shift) to avoid falling off edges while building.",
    "Food over 18 hunger regenerates hearts automatically.",
    "Smelting raw iron gives XP — collect the output to claim it.",
  ];
})();
