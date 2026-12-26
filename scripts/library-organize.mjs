#!/usr/bin/env node
/**
 * 一次性整理迁移脚本：把 `书本文件夹/国家地理儿童分级读物L0-L3` 的 95 个 PDF、75 个 MP3
 * 按 `src/data/libraryCatalog.json` 的权威映射搬入 `library/`，并生成书目清单。
 *
 * 用法：
 *   node scripts/library-organize.mjs --dry-run   # 只校验与预览，不移动文件
 *   npm run library:organize                      # 正式搬移并写出清单
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = path.join(ROOT, '书本文件夹', '国家地理儿童分级读物L0-L3');
const XLSX_PATH = path.join(ROOT, 'docs', 'reference', '国家地理儿童分级读物L0-L3书目核验表_含系列.xlsx');
const LIBRARY_DIR = path.join(ROOT, 'library');
const CATALOG_PATH = path.join(ROOT, 'src', 'data', 'libraryCatalog.json');
const DRY_RUN = process.argv.includes('--dry-run');

// ---------------------------------------------------------------------------
// 1. 显式 PDF 映射：源相对路径 → 目标 bookId（archive=true 表示旧横版归档，不进书库）
// ---------------------------------------------------------------------------
const PDF_SPEC = [
  // L0 根目录 17 本旧横版：其中 5 本无竖版替代，直接进入书库；12 本被「新增12本」替代并归档
  { src: 'L0 29本书/01-Trot Pony.pdf', bookId: 'ng-pr-trot-pony' },
  { src: 'L0 29本书/02-Swim Fish.pdf', bookId: 'ng-pr-swim-fish', archive: true },
  { src: 'L0 29本书/03-Slither Snake.pdf', bookId: 'ng-pr-slither-snake', archive: true },
  { src: 'L0 29本书/04-Race Day.pdf', bookId: 'ng-pr-race-day', archive: true },
  { src: 'L0 29本书/05-Go Cub.pdf', bookId: 'ng-pr-go-cub', archive: true },
  { src: 'L0 29本书/06-Hang On Monkey.pdf', bookId: 'ng-pr-hang-on-monkey', archive: true },
  { src: 'L0 29本书/07-Safari.pdf', bookId: 'ng-pr-safari', archive: true },
  { src: 'L0 29本书/08-Swing Sloth.pdf', bookId: 'ng-pr-swing-sloth', archive: true },
  { src: 'L0 29本书/09-Sleep Bear.pdf', bookId: 'ng-pr-sleep-bear', archive: true },
  { src: 'L0 29本书/10-Hop Bunny.pdf', bookId: 'ng-pr-hop-bunny', archive: true },
  { src: 'L0 29本书/11-Dive Dolphin.pdf', bookId: 'ng-pr-dive-dolphin' },
  { src: 'L0 29本书/12-Hoot Owl.pdf', bookId: 'ng-pr-hoot-owl', archive: true },
  { src: 'L0 29本书/13-Flutter Butterfly.pdf', bookId: 'ng-pr-flutter-butterfly', archive: true },
  { src: 'L0 29本书/14-Buzz Bee.pdf', bookId: 'ng-pr-buzz-bee' },
  { src: 'L0 29本书/15-Jump Pup.pdf', bookId: 'ng-pr-jump-pup', archive: true },
  { src: 'L0 29本书/16-Peek Ottor.pdf', bookId: 'ng-pr-peek-otter' },
  { src: 'L0 29本书/17-Play Kitty.pdf', bookId: 'ng-pr-play-kitty' },

  // 新增 12 本竖版（带文字层）：作为唯一规范版本进入书库
  { src: 'L0 29本书/新增12本/01 Flutter,Butterfly.pdf', bookId: 'ng-pr-flutter-butterfly' },
  { src: 'L0 29本书/新增12本/02 Go, Cub.pdf', bookId: 'ng-pr-go-cub' },
  { src: 'L0 29本书/新增12本/03 Hop,Bunny!.pdf', bookId: 'ng-pr-hop-bunny' },
  { src: 'L0 29本书/新增12本/04 Hoot,Owl!.pdf', bookId: 'ng-pr-hoot-owl' },
  { src: 'L0 29本书/新增12本/05 Sleep,Bear!.pdf', bookId: 'ng-pr-sleep-bear' },
  { src: 'L0 29本书/新增12本/06 Race Day.pdf', bookId: 'ng-pr-race-day' },
  { src: 'L0 29本书/新增12本/07 Slither Snake!.pdf', bookId: 'ng-pr-slither-snake' },
  { src: 'L0 29本书/新增12本/08 Hang On,Monkey!.pdf', bookId: 'ng-pr-hang-on-monkey' },
  { src: 'L0 29本书/新增12本/09 Swim,Fish!.pdf', bookId: 'ng-pr-swim-fish' },
  { src: 'L0 29本书/新增12本/10 Swing,Sloth!.pdf', bookId: 'ng-pr-swing-sloth' },
  { src: 'L0 29本书/新增12本/11 Jump,Pup!.pdf', bookId: 'ng-pr-jump-pup' },
  { src: 'L0 29本书/新增12本/12 Safari.pdf', bookId: 'ng-pr-safari' },

  // L1 文件夹 21 本（注意 Lizards 在核验表中属于 Level 2，Frogs 在 L2 文件夹但属于 Level 1）
  { src: 'L1 21本书/01-Spiders.pdf', bookId: 'ng-l1-spiders' },
  { src: 'L1 21本书/02-Meerkats.pdf', bookId: 'ng-l1-meerkats' },
  { src: 'L1 21本书/03-Ponies.pdf', bookId: 'ng-l1-ponies' },
  { src: 'L1 21本书/04-Koalas.pdf', bookId: 'ng-l1-koalas' },
  { src: 'L1 21本书/05-Lizards.pdf', bookId: 'ng-l2-lizards' },
  { src: 'L1 21本书/06-Sea Otters.pdf', bookId: 'ng-l1-sea-otters' },
  { src: 'L1 21本书/07-Lions.pdf', bookId: 'ng-l1-lions' },
  { src: 'L1 21本书/08-Owls.pdf', bookId: 'ng-l1-owls' },
  { src: 'L1 21本书/09-Predator Face-Off.pdf', bookId: 'ng-l1-predator' },
  { src: 'L1 21本书/10-Giraffes.pdf', bookId: 'ng-l1-giraffes' },
  { src: 'L1 21本书/11-Turtles.pdf', bookId: 'ng-l1-turtles' },
  { src: 'L1 21本书/12-Seed to Plant.pdf', bookId: 'ng-l1-seed-to-plant' },
  { src: 'L1 21本书/13-Dinosaurs.pdf', bookId: 'ng-l1-dinosaurs' },
  { src: 'L1 21本书/14-Halloween.pdf', bookId: 'ng-l1-halloween' },
  { src: 'L1 21本书/15-Trains.pdf', bookId: 'ng-l1-trains' },
  { src: 'L1 21本书/16-Trucks.pdf', bookId: 'ng-l1-trucks' },
  { src: 'L1 21本书/17-Weather.pdf', bookId: 'ng-l1-weather' },
  { src: 'L1 21本书/18-Planes.pdf', bookId: 'ng-l1-planes' },
  { src: 'L1 21本书/19-George Washington Carver.pdf', bookId: 'ng-l1-george-washington-carver' },
  { src: 'L1 21本书/20-Amelia Earhart.pdf', bookId: 'ng-l1-amelia-earhart' },
  { src: 'L1 21本书/21-Pope Francis.pdf', bookId: 'ng-l1-pope-francis' },

  // L2 文件夹 25 本
  { src: 'L2 25本书/01-Frogs.pdf', bookId: 'ng-l1-frogs' },
  { src: 'L2 25本书/02-Wolves.pdf', bookId: 'ng-l2-wolves' },
  { src: 'L2 25本书/03-Sea Turtles.pdf', bookId: 'ng-l2-sea-turtles' },
  { src: 'L2 25本书/04-Deadly Predators.pdf', bookId: 'ng-l2-deadly-predators' },
  { src: 'L2 25本书/05-Bees.pdf', bookId: 'ng-l2-bees' },
  { src: 'L2 25本书/06-Penguins.pdf', bookId: 'ng-l2-penguins' },
  { src: 'L2 25本书/07-Pandas.pdf', bookId: 'ng-l2-pandas' },
  { src: 'L2 25本书/08-Tigers.pdf', bookId: 'ng-l2-tigers' },
  { src: 'L2 25本书/09-Prehistoric Mammals.pdf', bookId: 'ng-l2-prehistoric-mammals' },
  { src: 'L2 25本书/10-Weird Sea Creatures.pdf', bookId: 'ng-l2-weird-sea-creatures' },
  { src: 'L2 25本书/11-Manatees.pdf', bookId: 'ng-l2-manatees' },
  { src: 'L2 25本书/12-Alligators and Crocodiles.pdf', bookId: 'ng-l2-alligators-and-crocodiles' },
  { src: 'L2 25本书/13-Cheetahs.pdf', bookId: 'ng-l2-cheetahs' },
  { src: 'L2 25本书/14-Snakes.pdf', bookId: 'ng-l2-snakes' },
  { src: 'L2 25本书/15-Saving Animal Babies.pdf', bookId: 'ng-l2-saving-animal-babies' },
  { src: 'L2 25本书/16-Dolphins.pdf', bookId: 'ng-l2-dolphins' },
  { src: 'L2 25本书/17-Rocks and Minerals.pdf', bookId: 'ng-l2-rocks' },
  { src: 'L2 25本书/18-Planets.pdf', bookId: 'ng-l2-planets' },
  { src: 'L2 25本书/19-Coral Reefs.pdf', bookId: 'ng-l2-coral-reefs' },
  { src: 'L2 25本书/20-Mummies.pdf', bookId: 'ng-l2-mummies' },
  { src: 'L2 25本书/21-Barack Obama.pdf', bookId: 'ng-l2-barack-obama' },
  { src: 'L2 25本书/22-Abraham Lincoln.pdf', bookId: 'ng-l2-abraham-lincoln' },
  { src: 'L2 25本书/23-George Washington.pdf', bookId: 'ng-l2-george-washington' },
  { src: 'L2 25本书/24-Thomas Edison.pdf', bookId: 'ng-l2-edison' },
  { src: 'L2 25本书/25-Alexander Graham Bell.pdf', bookId: 'ng-l2-bell' },

  // L3 文件夹 20 本
  { src: 'L3 20本书/01-Great Migrations Elephants.pdf', bookId: 'ng-l3-great-migrations-elephants' },
  { src: 'L3 20本书/02-Great Migrations Whales.pdf', bookId: 'ng-l3-great-migrations-whales' },
  { src: 'L3 20本书/03-Water.pdf', bookId: 'ng-l3-water' },
  { src: 'L3 20本书/04-Volcanoes.pdf', bookId: 'ng-l3-volcanoes' },
  { src: 'L3 20本书/05-Mars.pdf', bookId: 'ng-l3-mars' },
  { src: 'L3 20本书/06-Sacagawea.pdf', bookId: 'ng-l3-sacagawea' },
  { src: 'L3 20本书/07-Albert Einstein.pdf', bookId: 'ng-l3-albert-einstein' },
  { src: 'L3 20本书/08-Cleopatra.pdf', bookId: 'ng-l3-cleopatra' },
  { src: 'L3 20本书/09-Meteors.pdf', bookId: 'ng-l3-meteors' },
  { src: 'L3 20本书/10-Bears.pdf', bookId: 'ng-l3-bears' },
  { src: 'L3 20本书/11-Sonia Sotomayor.pdf', bookId: 'ng-l3-sonia-sotomayor' },
  { src: 'L3 20本书/12-Anne Frank.pdf', bookId: 'ng-l3-anne-frank' },
  { src: 'L3 20本书/13-Great Migrations Butterflies.pdf', bookId: 'ng-l3-great-migrations-butterflies' },
  { src: 'L3 20本书/14-Deadliest Animals.pdf', bookId: 'ng-l3-deadliest-animals' },
  { src: 'L3 20本书/15-Titanic.pdf', bookId: 'ng-l3-titanic' },
  { src: 'L3 20本书/16-Ibn al-Haytham.pdf', bookId: 'ng-l3-ibn-al-haytham' },
  { src: 'L3 20本书/17-Great Migrations Amazing Animal Journeys.pdf', bookId: 'ng-l3-great-migrations-amazing-animal-journeys' },
  { src: 'L3 20本书/18-Nelson Mandela.pdf', bookId: 'ng-l3-nelson-mandela' },
  { src: 'L3 20本书/19-Robots.pdf', bookId: 'ng-l3-robots' },
  { src: 'L3 20本书/20-Martin Luther King.pdf', bookId: 'ng-l3-martin-luther-king' },
];

// ---------------------------------------------------------------------------
// 2. 显式音频映射：源相对路径 → audioId（与 bookId 相同为配对音频，extra-* 为独立音频）
// ---------------------------------------------------------------------------
const LEVEL_BY_AUDIO_DIR = { PRE: 'PRE', '1级': 'L1', '2级': 'L2', '3级': 'L3' };

const AUDIO_SPEC = [
  // PRE 13 条 → 17 本 Pre-Reader 中的 13 本
  { src: '音频/PRE/01peek,otter.mp3', audioId: 'ng-pr-peek-otter' },
  { src: '音频/PRE/02hopbunny.mp3', audioId: 'ng-pr-hop-bunny' },
  { src: '音频/PRE/03jumppup.mp3', audioId: 'ng-pr-jump-pup' },
  { src: '音频/PRE/04hangonmonkey!.mp3', audioId: 'ng-pr-hang-on-monkey' },
  { src: '音频/PRE/05sleepbear.mp3', audioId: 'ng-pr-sleep-bear' },
  { src: '音频/PRE/06hoot owl!.mp3', audioId: 'ng-pr-hoot-owl' },
  { src: '音频/PRE/07swingsloth.mp3', audioId: 'ng-pr-swing-sloth' },
  { src: '音频/PRE/08swimfish.mp3', audioId: 'ng-pr-swim-fish' },
  { src: '音频/PRE/09safari.mp3', audioId: 'ng-pr-safari' },
  { src: '音频/PRE/10divedolphin!.mp3', audioId: 'ng-pr-dive-dolphin' },
  { src: '音频/PRE/11playkitty!.mp3', audioId: 'ng-pr-play-kitty' },
  { src: '音频/PRE/12flutterbutterfly.mp3', audioId: 'ng-pr-flutter-butterfly' },
  { src: '音频/PRE/13gocub.mp3', audioId: 'ng-pr-go-cub' },

  // 1级 20 条（含 5 条仅配对已有内置书：Polar Bears / Caterpillar to Butterfly / Red Pandas / Ants / Storms）
  { src: '音频/1级/01dinosaurs.mp3', audioId: 'ng-l1-dinosaurs' },
  { src: '音频/1级/02trucks.mp3', audioId: 'ng-l1-trucks' },
  { src: '音频/1级/03ameliaearhart.mp3', audioId: 'ng-l1-amelia-earhart' },
  { src: '音频/1级/04Ponies.mp3', audioId: 'ng-l1-ponies' },
  { src: '音频/1级/05trains.mp3', audioId: 'ng-l1-trains' },
  { src: '音频/1级/06Polar Bears.mp3', audioId: 'ng-l1-polar-bears' },
  { src: '音频/1级/10Sea Otters.mp3', audioId: 'ng-l1-sea-otters' },
  { src: '音频/1级/11Meerkats.mp3', audioId: 'ng-l1-meerkats' },
  { src: '音频/1级/12Halloween.mp3', audioId: 'ng-l1-halloween' },
  { src: '音频/1级/13Frogs.mp3', audioId: 'ng-l1-frogs' },
  { src: '音频/1级/14Caterpillar to Butterfly.mp3', audioId: 'ng-l1-butterfly' },
  { src: '音频/1级/15Koalas.mp3', audioId: 'ng-l1-koalas' },
  { src: '音频/1级/16Red Pandas.mp3', audioId: 'ng-l1-red-pandas' },
  { src: '音频/1级/17Owls.mp3', audioId: 'ng-l1-owls' },
  { src: '音频/1级/18Seed to Plant.mp3', audioId: 'ng-l1-seed-to-plant' },
  { src: '音频/1级/19.Spiders.mp3', audioId: 'ng-l1-spiders' },
  { src: '音频/1级/20Weather.mp3', audioId: 'ng-l1-weather' },
  { src: '音频/1级/7Lions.mp3', audioId: 'ng-l1-lions' },
  { src: '音频/1级/8Ants.mp3', audioId: 'ng-l1-ants' },
  { src: '音频/1级/9Storms.mp3', audioId: 'ng-l1-storms' },

  // 2级 27 条（sharks 仅配对已有内置书；bats / monkeys / ugly animals 为独立音频）
  { src: '音频/2级/01bats.mp3', audioId: 'extra-bats' },
  { src: '音频/2级/02weird sea creatures.mp3', audioId: 'ng-l2-weird-sea-creatures' },
  { src: '音频/2级/04seaturtles.mp3', audioId: 'ng-l2-sea-turtles' },
  { src: '音频/2级/05penguins.mp3', audioId: 'ng-l2-penguins' },
  { src: '音频/2级/06lizards.mp3', audioId: 'ng-l2-lizards' },
  { src: '音频/2级/07snakes.mp3', audioId: 'ng-l2-snakes' },
  { src: '音频/2级/08dolphins.mp3', audioId: 'ng-l2-dolphins' },
  { src: '音频/2级/09sharks.mp3', audioId: 'ng-l2-sharks' },
  { src: '音频/2级/10deadlypredators.mp3', audioId: 'ng-l2-deadly-predators' },
  { src: '音频/2级/11volcanoes.mp3', audioId: 'ng-l3-volcanoes' },
  { src: '音频/2级/12brackobama.mp3', audioId: 'ng-l2-barack-obama' },
  { src: '音频/2级/13pandas.mp3', audioId: 'ng-l2-pandas' },
  { src: '音频/2级/14manatees.mp3', audioId: 'ng-l2-manatees' },
  { src: '音频/2级/15wolves.mp3', audioId: 'ng-l2-wolves' },
  { src: '音频/2级/16planets.mp3', audioId: 'ng-l2-planets' },
  { src: '音频/2级/17monkeys.mp3', audioId: 'extra-monkeys' },
  { src: '音频/2级/18alligatorsandcrocoditles.mp3', audioId: 'ng-l2-alligators-and-crocodiles' },
  { src: '音频/2级/19prehistoric mammals.mp3', audioId: 'ng-l2-prehistoric-mammals' },
  { src: '音频/2级/20rocks and minerals.mp3', audioId: 'ng-l2-rocks' },
  { src: '音频/2级/21ugly animals.mp3', audioId: 'extra-ugly-animals' },
  { src: '音频/2级/22 saving animal babies.mp3', audioId: 'ng-l2-saving-animal-babies' },
  { src: '音频/2级/23tiger.mp3', audioId: 'ng-l2-tigers' },
  { src: '音频/2级/24alexandergrahambell.mp3', audioId: 'ng-l2-bell' },
  { src: '音频/2级/25cheetahs.mp3', audioId: 'ng-l2-cheetahs' },
  { src: '音频/2级/26coralreefs.mp3', audioId: 'ng-l2-coral-reefs' },
  { src: '音频/2级/27georgewashington.mp3', audioId: 'ng-l2-george-washington' },
  { src: '音频/2级/28thomasedison.mp3', audioId: 'ng-l2-edison' },

  // 3级 15 条（catsvsdogs / wildfires 为独立音频）
  { src: '音频/3级/01butterfly.mp3', audioId: 'ng-l3-great-migrations-butterflies' },
  { src: '音频/3级/02water.mp3', audioId: 'ng-l3-water' },
  { src: '音频/3级/03sacagawea.mp3', audioId: 'ng-l3-sacagawea' },
  { src: '音频/3级/04mars.mp3', audioId: 'ng-l3-mars' },
  { src: '音频/3级/05meteors.mp3', audioId: 'ng-l3-meteors' },
  { src: '音频/3级/06elephant.mp3', audioId: 'ng-l3-great-migrations-elephants' },
  { src: '音频/3级/07deadliestanimals.mp3', audioId: 'ng-l3-deadliest-animals' },
  { src: '音频/3级/08annefrank.mp3', audioId: 'ng-l3-anne-frank' },
  { src: '音频/3级/09titanic.mp3', audioId: 'ng-l3-titanic' },
  { src: '音频/3级/10robot.mp3', audioId: 'ng-l3-robots' },
  { src: '音频/3级/11nelsonmandela.mp3', audioId: 'ng-l3-nelson-mandela' },
  { src: '音频/3级/12catsvsdogs.mp3', audioId: 'extra-cats-vs-dogs' },
  { src: '音频/3级/13whales.mp3', audioId: 'ng-l3-great-migrations-whales' },
  { src: '音频/3级/14amazinganimaljourneys.mp3', audioId: 'ng-l3-great-migrations-amazing-animal-journeys' },
  { src: '音频/3级/15wildfires.mp3', audioId: 'extra-wildfires' },
];

const EXTRA_AUDIO_META = {
  'extra-bats': { title: 'Bats', level: 'L2' },
  'extra-monkeys': { title: 'Monkeys', level: 'L2' },
  'extra-ugly-animals': { title: 'Ugly Animals', level: 'L2' },
  'extra-cats-vs-dogs': { title: 'Cats vs Dogs', level: 'L3' },
  'extra-wildfires': { title: 'Wildfires', level: 'L3' },
};

// 仅配对已有内置书（无本地 PDF）的 6 条音频：不新增书，只在有声清单播放
const SEED_ONLY_AUDIO_META = {
  'ng-l1-polar-bears': { title: 'Polar Bears', level: 'L1' },
  'ng-l1-butterfly': { title: 'Caterpillar to Butterfly', level: 'L1' },
  'ng-l1-red-pandas': { title: 'Red Pandas', level: 'L1' },
  'ng-l1-ants': { title: 'Ants', level: 'L1' },
  'ng-l1-storms': { title: 'Storms', level: 'L1' },
  'ng-l2-sharks': { title: 'Sharks!', level: 'L2' },
};

// 核验表书名（规范化后）→ 已有静态种子书 ID（30 本，不生成新书）
const EXISTING_SEED_BY_TITLE = {
  lions: 'ng-l1-lions',
  ponies: 'ng-l1-ponies',
  meerkats: 'ng-l1-meerkats',
  weather: 'ng-l1-weather',
  'seed to plant': 'ng-l1-seed-to-plant',
  halloween: 'ng-l1-halloween',
  owls: 'ng-l1-owls',
  'predator face off': 'ng-l1-predator',
  frogs: 'ng-l1-frogs',
  spiders: 'ng-l1-spiders',
  trucks: 'ng-l1-trucks',
  dinosaurs: 'ng-l1-dinosaurs',
  trains: 'ng-l1-trains',
  koalas: 'ng-l1-koalas',
  giraffes: 'ng-l1-giraffes',
  planes: 'ng-l1-planes',
  'sea otters': 'ng-l1-sea-otters',
  turtles: 'ng-l1-turtles',
  snakes: 'ng-l2-snakes',
  cheetahs: 'ng-l2-cheetahs',
  penguins: 'ng-l2-penguins',
  'rocks and minerals': 'ng-l2-rocks',
  dolphins: 'ng-l2-dolphins',
  planets: 'ng-l2-planets',
  'sea turtles': 'ng-l2-sea-turtles',
  'alexander graham bell': 'ng-l2-bell',
  mummies: 'ng-l2-mummies',
  'thomas edison': 'ng-l2-edison',
  volcanoes: 'ng-l3-volcanoes',
  robots: 'ng-l3-robots',
};

// 新增 53 本的 slug 特例（其余按书名自动生成）
const NEW_SLUG_OVERRIDES = {
  'hop, bunny! explore the forest': 'hop-bunny',
  'swing, sloth! explore the rain forest': 'swing-sloth',
  'swim, fish! explore the coral reef': 'swim-fish',
  'peek, otter!': 'peek-otter',
  'ibn al-haytham: the man who discovered how we see': 'ibn-al-haytham',
  'martin luther king, jr.': 'martin-luther-king',
};

const TOPIC_MAP = {
  自然科学: 'science',
  海洋生物: 'ocean',
  自然灾害: 'disaster',
  机械工程: 'engineering',
  太空宇宙: 'space',
  古文明考古: 'ancient',
  自由泛读: 'general',
};

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
function decodeXmlEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeTitle(title) {
  return title
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titleToSlug(title) {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseLexile(raw) {
  const label = String(raw || '').trim();
  const m = label.match(/^(NC|IG|HL|AD)?\s*(\d+)\s*L?$/i);
  if (!m) return { lexile: null, lexilePrefix: null, lexileLabel: label || '未评级' };
  const prefixRaw = (m[1] || '').toUpperCase();
  // 现有 LexilePrefix 只支持 NC / IG / HL；AD 仅作数值记录，前缀留空
  const lexilePrefix = prefixRaw === 'NC' || prefixRaw === 'IG' || prefixRaw === 'HL' ? prefixRaw : null;
  return { lexile: Number(m[2]), lexilePrefix, lexileLabel: label };
}

function parseLevel(series) {
  if (/Pre-Reader/i.test(series)) return 'PRE';
  if (/Level 1\b/i.test(series)) return 'L1';
  if (/Level 2\b/i.test(series)) return 'L2';
  return 'L3';
}

function parseTopics(mainRaw, subRaw) {
  const keys = [];
  for (const raw of [mainRaw, subRaw]) {
    const label = String(raw || '').trim();
    if (!label) continue;
    const key = TOPIC_MAP[label];
    if (!key) throw new Error(`未知主题标签：${label}`);
    if (!keys.includes(key)) keys.push(key);
  }
  return keys.length > 0 ? keys : ['science'];
}

function readDurationSec(filePath) {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nk=1:nw=1', filePath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    const value = Number(out);
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  } catch {
    return null;
  }
}

function moveFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) {
    throw new Error(`目标已存在，拒绝覆盖：${path.relative(ROOT, dest)}`);
  }
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    } else {
      throw err;
    }
  }
}

function removeEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) removeEmptyDirs(full);
    else if (entry.name === '.DS_Store') fs.rmSync(full, { force: true });
  }
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

async function readXlsxRows() {
  const zip = await JSZip.loadAsync(fs.readFileSync(XLSX_PATH));
  const sheetFile = zip.file('xl/worksheets/sheet1.xml');
  if (!sheetFile) throw new Error('xlsx 中未找到 xl/worksheets/sheet1.xml');
  const sheetXml = await sheetFile.async('string');

  let sharedStrings = [];
  const sharedFile = zip.file('xl/sharedStrings.xml');
  if (sharedFile) {
    const sharedXml = await sharedFile.async('string');
    sharedStrings = Array.from(sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) =>
      Array.from(m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g))
        .map((t) => decodeXmlEntities(t[1]))
        .join('')
    );
  }

  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const values = {};
    for (const cellMatch of rowMatch[1].matchAll(/<c\s+([^>]*?)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      if (!refMatch) continue;
      const col = refMatch[1];
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const type = typeMatch ? typeMatch[1] : '';
      let text = '';
      if (type === 'inlineStr') {
        text = Array.from(body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g))
          .map((t) => decodeXmlEntities(t[1]))
          .join('');
      } else {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        text = type === 's' ? sharedStrings[Number(raw)] ?? '' : raw;
      }
      values[col] = text.trim();
    }
    if (values.A) rows.push(values);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  if (!fs.existsSync(SOURCE_DIR)) {
    if (fs.existsSync(path.join(LIBRARY_DIR, 'books'))) {
      console.log('✔ 源目录已不存在，library/books 已就绪，视为已整理完成。');
      return;
    }
    throw new Error(`未找到源目录：${path.relative(ROOT, SOURCE_DIR)}`);
  }

  // 1) 读取核验表
  const rows = (await readXlsxRows()).filter((r) => r.G && r.G !== '系列');
  if (rows.length !== 83) throw new Error(`核验表书目数量应为 83，实际解析到 ${rows.length}`);

  // 2) 校验 PDF / 音频映射覆盖所有源文件
  const actualPdfs = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.toLowerCase().endsWith('.pdf')) actualPdfs.push(path.relative(SOURCE_DIR, full).split(path.sep).join('/'));
    }
  };
  walk(SOURCE_DIR);
  const specPdfSrcs = new Set(PDF_SPEC.map((s) => s.src));
  for (const src of actualPdfs) if (!specPdfSrcs.has(src)) throw new Error(`PDF 未在映射表中：${src}`);
  for (const spec of PDF_SPEC) {
    if (!fs.existsSync(path.join(SOURCE_DIR, spec.src))) throw new Error(`映射表中的源 PDF 不存在：${spec.src}`);
  }
  if (actualPdfs.length !== 95 || PDF_SPEC.length !== 95) {
    throw new Error(`PDF 源数量异常：磁盘 ${actualPdfs.length}，映射表 ${PDF_SPEC.length}（预期 95）`);
  }
  const canonicalPdfById = new Map();
  const archiveSpecs = [];
  for (const spec of PDF_SPEC) {
    if (spec.archive) archiveSpecs.push(spec);
    else if (canonicalPdfById.has(spec.bookId)) throw new Error(`PDF 规范映射重复：${spec.bookId}`);
    else canonicalPdfById.set(spec.bookId, spec);
  }
  if (canonicalPdfById.size !== 83 || archiveSpecs.length !== 12) {
    throw new Error(`PDF 映射结果异常：规范 ${canonicalPdfById.size} 本，归档 ${archiveSpecs.length} 本`);
  }

  const audioDir = path.join(SOURCE_DIR, '音频');
  const actualMp3s = [];
  const walkAudio = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkAudio(full);
      else if (entry.name.toLowerCase().endsWith('.mp3')) actualMp3s.push(path.relative(SOURCE_DIR, full).split(path.sep).join('/'));
    }
  };
  walkAudio(audioDir);
  const specAudioSrcs = new Set(AUDIO_SPEC.map((s) => s.src));
  for (const src of actualMp3s) if (!specAudioSrcs.has(src)) throw new Error(`音频未在映射表中：${src}`);
  for (const spec of AUDIO_SPEC) {
    if (!fs.existsSync(path.join(SOURCE_DIR, spec.src))) throw new Error(`映射表中的源音频不存在：${spec.src}`);
  }
  if (actualMp3s.length !== 75 || AUDIO_SPEC.length !== 75) {
    throw new Error(`音频源数量异常：磁盘 ${actualMp3s.length}，映射表 ${AUDIO_SPEC.length}（预期 75）`);
  }
  const audioSpecById = new Map();
  for (const spec of AUDIO_SPEC) {
    if (audioSpecById.has(spec.audioId)) throw new Error(`音频映射重复：${spec.audioId}`);
    audioSpecById.set(spec.audioId, spec);
  }

  // 3) 组装书目清单
  const books = [];
  const seenIds = new Set();
  for (const row of rows) {
    const title = row.A;
    const author = row.B || '';
    const wordCount = Number(String(row.C || '').replace(/[^\d]/g, '')) || 0;
    const series = row.G;
    const level = parseLevel(series);
    const normalized = normalizeTitle(title);
    let bookId = EXISTING_SEED_BY_TITLE[normalized];
    let seed = 'existing';
    if (!bookId) {
      seed = 'new';
      const lower = title.toLowerCase();
      const slug = NEW_SLUG_OVERRIDES[lower] || titleToSlug(title);
      const prefix = level === 'PRE' ? 'ng-pr' : level === 'L1' ? 'ng-l1' : level === 'L2' ? 'ng-l2' : 'ng-l3';
      bookId = `${prefix}-${slug}`;
    }
    if (seenIds.has(bookId)) throw new Error(`bookId 重复：${bookId}（${title}）`);
    seenIds.add(bookId);
    if (!canonicalPdfById.has(bookId)) throw new Error(`书目 ${bookId}（${title}）没有对应的规范 PDF`);

    const { lexile, lexilePrefix, lexileLabel } = parseLexile(row.F);
    const audioSpec = audioSpecById.get(bookId);
    let audio = null;
    if (audioSpec) {
      const dirPart = audioSpec.src.split('/')[1];
      const levelByDir = LEVEL_BY_AUDIO_DIR[dirPart];
      audio = {
        file: `audio/${bookId}.mp3`,
        durationSec: readDurationSec(path.join(SOURCE_DIR, audioSpec.src)),
        level: levelByDir,
      };
    }

    books.push({
      bookId,
      seed,
      title,
      author,
      wordCount,
      topics: parseTopics(row.D, row.E),
      lexile,
      lexilePrefix,
      lexileLabel,
      level,
      series,
      pdf: `books/${bookId}.pdf`,
      audio,
    });
  }

  const catalogIds = new Set(books.map((b) => b.bookId));
  for (const bookId of canonicalPdfById.keys()) {
    if (!catalogIds.has(bookId)) throw new Error(`规范 PDF 映射的 bookId 不在核验表中：${bookId}`);
  }
  for (const spec of AUDIO_SPEC) {
    if (spec.audioId.startsWith('extra-')) continue;
    if (!catalogIds.has(spec.audioId) && !SEED_ONLY_AUDIO_META[spec.audioId]) {
      throw new Error(`音频映射目标既不在书库清单也不是允许的已有种子书：${spec.audioId}`);
    }
  }

  const extraAudio = Object.entries(EXTRA_AUDIO_META).map(([id, meta]) => {
    const spec = audioSpecById.get(id);
    if (!spec) throw new Error(`独立音频缺少源映射：${id}`);
    return {
      id,
      title: meta.title,
      level: meta.level,
      file: `audio/_extras/${id}.mp3`,
      durationSec: readDurationSec(path.join(SOURCE_DIR, spec.src)),
    };
  });
  for (const id of audioSpecById.keys()) {
    if (id.startsWith('extra-') && !EXTRA_AUDIO_META[id]) throw new Error(`独立音频缺少元数据：${id}`);
  }

  const seedOnlyAudio = Object.entries(SEED_ONLY_AUDIO_META).map(([id, meta]) => {
    const spec = audioSpecById.get(id);
    if (!spec) throw new Error(`仅配对内置书的音频缺少源映射：${id}`);
    return {
      id,
      title: meta.title,
      level: meta.level,
      file: `audio/${id}.mp3`,
      durationSec: readDurationSec(path.join(SOURCE_DIR, spec.src)),
    };
  });
  for (const spec of AUDIO_SPEC) {
    if (!spec.audioId.startsWith('extra-') && !catalogIds.has(spec.audioId) && !SEED_ONLY_AUDIO_META[spec.audioId]) {
      throw new Error(`音频目标缺少元数据：${spec.audioId}`);
    }
  }

  const catalog = { version: 1, books, extraAudio, seedOnlyAudio };
  const newCount = books.filter((b) => b.seed === 'new').length;
  const existingCount = books.filter((b) => b.seed === 'existing').length;
  const pairedCount = books.filter((b) => b.audio).length;
  console.log(`书目：${books.length}（新增种子 ${newCount}，复用已有 ${existingCount}）`);
  console.log(`PDF：规范 ${canonicalPdfById.size}，归档 ${archiveSpecs.length}`);
  console.log(`音频：配对本地书 ${pairedCount}，仅配内置书 ${seedOnlyAudio.length}，独立 ${extraAudio.length}，总映射 ${AUDIO_SPEC.length}`);

  if (DRY_RUN) {
    console.log('（--dry-run 模式：仅校验，不移动文件、不写清单）');
    return;
  }

  // 4) 写入清单
  fs.mkdirSync(path.dirname(CATALOG_PATH), { recursive: true });
  fs.writeFileSync(CATALOG_PATH, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  console.log(`✔ 已写入 ${path.relative(ROOT, CATALOG_PATH)}`);

  // 5) 搬移 PDF
  for (const spec of canonicalPdfById.values()) {
    moveFile(path.join(SOURCE_DIR, spec.src), path.join(LIBRARY_DIR, 'books', `${spec.bookId}.pdf`));
  }
  for (const spec of archiveSpecs) {
    moveFile(path.join(SOURCE_DIR, spec.src), path.join(LIBRARY_DIR, 'archive', 'l0-landscape', `${spec.bookId}.pdf`));
  }
  console.log(`✔ 已搬移 PDF：${canonicalPdfById.size} 本入书库，${archiveSpecs.length} 本旧横版入归档`);

  // 6) 搬移音频
  for (const spec of AUDIO_SPEC) {
    const dest = spec.audioId.startsWith('extra-')
      ? path.join(LIBRARY_DIR, 'audio', '_extras', `${spec.audioId}.mp3`)
      : path.join(LIBRARY_DIR, 'audio', `${spec.audioId}.mp3`);
    moveFile(path.join(SOURCE_DIR, spec.src), dest);
  }
  console.log(`✔ 已搬移音频：${AUDIO_SPEC.length} 条`);

  // 7) 清理空源目录（含 .DS_Store）
  removeEmptyDirs(SOURCE_DIR);
  const bookFolder = path.join(ROOT, '书本文件夹');
  if (fs.existsSync(bookFolder)) removeEmptyDirs(bookFolder);
  console.log('✔ 已清理空的 书本文件夹/');
}

main().catch((err) => {
  console.error(`✖ 整理失败：${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
