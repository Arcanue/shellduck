/** Word lists for Hangman. All lowercase a-z. Split on whitespace at load time. */

const split = (s: string): string[] => s.split(/\s+/).filter(Boolean);

export const CATEGORIES: Record<string, string[]> = {
  'Programming': split(`
    javascript typescript python variable function compiler terminal keyboard database algorithm browser server network
    kernel pointer recursion binary debugger framework library docker commit branch merge rebase package module syntax
    protocol encryption bandwidth firewall cursor pixel bitmap cache thread socket router script markdown linux golang
    boolean integer string array object promise closure lambda iterator generics schema query index cookie session token
    bytecode compiler runtime variable constant parameter argument callback exception inheritance interface polymorphism
    refactor deploy pipeline container cluster endpoint payload latency throughput regex hashmap stack queue graph tree
    semicolon bracket loop vector matrix tensor kubernetes repository terminal monitor`),
  'Animals': split(`
    elephant giraffe penguin dolphin kangaroo octopus hedgehog squirrel crocodile butterfly flamingo cheetah leopard
    gorilla hamster chipmunk raccoon platypus armadillo porcupine walrus lobster jellyfish seahorse starfish scorpion
    mosquito dragonfly ladybug grasshopper woodpecker pelican parrot peacock ostrich vulture falcon sparrow turtle
    lizard iguana chameleon tortoise salamander otter beaver badger weasel ferret moose buffalo antelope gazelle zebra
    hippo rhino panda koala sloth lemur meerkat wombat narwhal manatee orca shark piranha salmon trout tuna swan goose
    rabbit donkey camel llama alpaca coyote jackal hyena bison cobra python viper gecko toad newt snail`),
  'Food': split(`
    pizza burger noodles spaghetti sandwich pancake waffle croissant avocado broccoli cucumber pineapple strawberry
    blueberry raspberry watermelon coconut mango papaya banana cherry peach apricot pomegranate cauliflower asparagus
    zucchini eggplant mushroom potato tomato carrot spinach lettuce cabbage radish pumpkin chocolate vanilla caramel
    cinnamon ginger pepper garlic onion basil oregano parsley cheese butter yogurt omelette sausage bacon dumpling sushi
    burrito taco lasagna risotto pretzel donut cupcake brownie cookie biscuit pudding custard marshmallow popcorn
    pistachio hazelnut almond walnut peanut lemonade smoothie espresso cappuccino porridge granola baguette`),
  'Space': split(`
    galaxy planet comet asteroid meteor nebula quasar pulsar supernova blackhole orbit eclipse telescope astronaut rocket
    satellite gravity universe cosmos constellation saturn jupiter neptune mercury venus mars uranus pluto moon sunspot
    solstice equinox milkyway wormhole spacecraft shuttle lander rover capsule payload launchpad cosmonaut starlight
    stardust darkmatter lightyear parsec zenith horizon crater lunar solar stellar celestial aurora corona`),
  'Entertainment': split(`
    adventure mystery thriller comedy horror romance fantasy western musical documentary animation superhero detective
    spaceship dragon wizard pirate treasure villain sidekick sequel trilogy director producer cinema popcorn soundtrack
    orchestra guitar violin trumpet saxophone drummer concert festival theater costume character screenplay audience
    blockbuster premiere cartoon puppet circus magician acrobat karaoke melody rhythm harmony chorus lyrics ballad opera`),
  'Countries': split(`
    argentina australia austria belgium brazil canada chile china colombia croatia cuba denmark ecuador egypt england
    estonia finland france germany greece iceland india indonesia ireland israel italy jamaica japan kenya latvia lebanon
    malaysia mexico morocco nepal netherlands norway pakistan panama peru philippines poland portugal romania russia
    scotland senegal singapore slovakia spain sweden switzerland thailand tunisia turkey ukraine uruguay vietnam wales
    zimbabwe`),
  'Nature': split(`
    mountain volcano waterfall glacier rainbow thunder lightning tornado hurricane blizzard avalanche earthquake desert
    jungle forest meadow valley canyon island lagoon river ocean beach coral reef swamp prairie tundra savanna cavern
    sunrise sunset breeze monsoon drizzle puddle boulder pebble crystal driftwood redwood maple willow bamboo cactus
    orchid tulip daisy sunflower lavender jasmine clover fern moss mushroom acorn pinecone`),
  'Sports & Games': split(`
    football baseball basketball volleyball badminton tennis hockey cricket rugby archery fencing skiing snowboard
    surfing skateboard gymnastics marathon sprint hurdles javelin discus wrestling boxing karate judo cycling rowing
    sailing climbing bowling billiards darts chess checkers backgammon crossword sudoku puzzle trampoline referee
    champion trophy stadium goalkeeper penalty tournament scoreboard playoffs`),
  'Everyday Objects': split(`
    umbrella backpack envelope notebook scissors stapler eraser pencil calendar lantern candle mirror blanket pillow
    curtain wardrobe bookshelf teapot kettle toaster blender spatula ladle colander thermos bicycle helmet suitcase
    passport wallet keychain flashlight battery charger headphones speaker camera tripod compass hammer wrench screwdriver
    ladder bucket broom sponge towel soap toothbrush`),
  'Science': split(`
    molecule atom proton neutron electron photon gravity magnet voltage circuit enzyme protein neuron chromosome genome
    bacteria virus fossil mineral element isotope catalyst reaction hypothesis experiment laboratory microscope
    thermometer barometer pendulum friction velocity momentum entropy plasma laser quantum evolution ecosystem
    photosynthesis hydrogen oxygen carbon nitrogen helium sodium calcium`),
};

/** Flat list of every categorized word with its category. */
export const CATEGORIZED: { word: string; category: string }[] = (() => {
  const seen = new Set<string>();
  const out: { word: string; category: string }[] = [];
  for (const [category, list] of Object.entries(CATEGORIES)) {
    for (const word of list) {
      if (!/^[a-z]{4,12}$/.test(word) || seen.has(word)) continue;
      seen.add(word);
      out.push({ word, category });
    }
  }
  return out;
})();

/** Everyday English words, used (together with the categories) as Claude's guessing dictionary. */
const COMMON = split(`
  able about above accept accident account across act action active actor actual add address admit adult advice affect
  afraid after again against age agent ago agree ahead air alarm album alive all allow almost alone along already also
  always amount ancient anger angle angry animal another answer any anyone anything apart apple appear area argue arm army
  around arrive art artist ask asleep attack attempt attend aunt autumn average avoid awake aware away baby back bad bag
  baker balance ball band bank bar base basic basket bath battle beach bear beat beautiful because become bed bedroom
  beer before begin behind believe bell belong below belt bench bend beside best better between beyond big bill bird birth
  bit bite bitter black blade blame blank blind block blood blow blue board boat body boil bone book boot border born boss
  both bother bottle bottom bowl box boy brain brake branch brave bread break breath brick bridge brief bright bring broad
  broken brother brown brush build burn burst bus business busy but button buy cabin cable cake call calm camp can candy
  cap capital captain car card care careful carry case cash cast cat catch cause ceiling cell center century certain chain
  chair chalk chance change channel chapter charge chart chase cheap check cheek chest chicken chief child chin choice
  choose church circle city claim class clean clear clever click cliff climb clock close cloth cloud club coach coal coast
  coat code coffee cold collect college color column come comfort common company compare complete concern condition
  connect consider contain content control cook cool copy corn corner correct cost cotton cough count country couple course
  court cousin cover cow crack craft crash crazy cream create creature crew crime crop cross crowd crown cruel cry culture
  cup curious current curve customer cut cute daily damage dance danger dark date daughter day dead deal dear death debate
  decide deck deep deer degree delay deliver demand depend depth describe desert design desk detail develop dial diamond
  diary dictionary die diet different difficult dig dinner direct dirt dirty discover discuss disease dish distance
  distant divide doctor dollar door double doubt down dozen draft drag drain drama draw dream dress drink drive drop drum
  dry duck dull during dust duty eager ear early earn earth ease east easy eat edge editor effect effort egg eight either
  elbow elder election else empty encourage end enemy energy engine enjoy enough enter entire entrance equal error escape
  even evening event ever every evidence exact example excellent except exchange excite excuse exercise exist expect
  expensive explain express extra eye face fact factory fail fair faith fall false family famous fan far farm farmer fashion
  fast fat father fault fear feature feed feel female fence festival fever few field fifteen fifty fight figure fill film
  final find fine finger finish fire firm first fish fit five fix flag flame flat flavor flesh flight float flood floor
  flour flow flower fly fog fold follow food fool foot force foreign forest forget fork form formal fortune forward found
  four fox frame free freeze fresh friend frighten frog front frozen fruit full fun funny fur furniture future gain game
  garage garden gas gate gather gear general gentle gift girl give glad glass glove glue goal goat gold good government
  grab grade grain grand grass grave gray great green greet grey grid grocery ground group grow guard guess guest guide
  guitar habit hair half hall hand handle hang happen happy hard hat hate have head health hear heart heat heavy height
  hello help hen here hero hide high hill hint hire history hit hobby hold hole holiday home honest honey hook hope horn
  horse hospital host hot hotel hour house however huge human humble hundred hungry hunt hurry hurt husband ice idea
  identify ill image imagine important improve inch include income increase indeed industry inform inside insist instead
  intend interest invite iron island issue item jacket jam jar jaw jelly jewel job join joke journey joy judge juice jump
  jury just keep key kick kid kill kind king kiss kitchen kite knee knife knock know label labor lack lady lake lamp land
  language large last late laugh law lawn lay layer lazy lead leaf learn least leather leave left leg legal lemon lend
  length less lesson let letter level liberty lie life lift light like limit line link lion lip liquid list listen little
  live load loaf local lock log lonely long look loose lose loss lost lot loud love low lower luck lunch machine mad magic
  mail main major make male man manage manner many map march mark market marry mask mass master match material matter may
  maybe meal mean measure meat medal medicine medium meet melon member memory mental mention menu mercy merry mess message
  metal method middle might mild mile milk mill mind mine minor minute mirror miss mistake mix model modern moment money
  monkey month mood moral more morning most mother motion motor mouse mouth move movie much mud music must mystery nail
  name narrow nation native near neat neck need needle neighbor neither nerve nest net never new news next nice night nine
  noble nobody noise none noon normal north nose note nothing notice novel now number nurse nut obey object ocean odd offer
  office officer often oil old once one onion only open opinion option orange order ordinary organ other ought outside oven
  over owe own owner pace pack page pain paint pair palace pale pan pants paper parent park part party pass past paste path
  patient pattern pause pay peace pear pen people perfect perform perhaps period person pet phone photo phrase physical
  piano pick picture pie piece pig pile pill pilot pin pink pipe pitch place plain plan plane plant plastic plate play
  pleasant please plenty plot plug plus pocket poem poet point poison polar police polite pond pool poor popular port pose
  position possible post pot pour powder power practice praise pray prefer prepare present president press pretty prevent
  price pride prince print prison private prize problem process produce product profit program promise proof proper protect
  proud prove public pull pump punish pupil pure purple purpose push put quarter queen question quick quiet quite quote
  race radio rail rain raise range rapid rare rate rather raw reach read ready real reason receive recent record red reduce
  refuse region regret relax release remain remember remove repair repeat reply report rescue respect rest result return
  reward rhythm rice rich ride right ring rise risk road roast rock role roll roof room root rope rose rough round route
  row royal rub rubber rude rule run rush sad safe sail salad salary sale salt same sand save say scale scene school score
  scratch scream screen sea search season seat second secret section see seed seem seldom sell send sense sentence serious
  serve service set settle seven several shade shadow shake shall shame shape share sharp she sheep sheet shelf shell
  shine ship shirt shock shoe shoot shop shore short should shoulder shout show shower shut shy sick side sight sign
  signal silence silent silk silly silver similar simple since sing single sink sister sit six size skill skin skirt sky
  slave sleep slide slim slip slow small smart smell smile smoke smooth snake snow soap social sock soft soil soldier solid
  solve some somebody someone son song soon sorry sort soul sound soup sour south space spare speak special speech speed
  spell spend spirit spoon sport spot spread spring square stage stair stamp stand star start state station stay steal steam
  steel steep step stick still stomach stone stop store storm story straight strange stream street strength stretch strike
  string strong student study stuff stupid subject succeed such sudden sugar suggest suit summer sun supper supply support
  suppose sure surface surprise swallow swear sweat sweet swim swing switch sword symbol system table tail take talk tall
  taste tax tea teach team tear tell ten tend tent term terrible test than thank that theme then theory there thick thief
  thin thing think third thirty this though thought thousand thread threat three throat through throw thumb ticket tide tidy
  tie tight till time tin tiny tip tire title today toe together toilet tomorrow tone tongue tonight too tool tooth top topic
  total touch tough tour toward tower town toy track trade traffic train trap travel tray treat tree trial trick trip
  trouble truck true trust truth try tube tune turn twelve twenty twice twin two type ugly uncle under understand unit
  unless until upon upper upset use useful usual vacation value van various vast vegetable very view village visit voice
  volume vote wage wait wake walk wall want war warm warn wash waste watch water wave way weak wealth wear weather wedding
  week weight welcome well west wet whale what wheat wheel when where whether which while whisper white who whole why wide
  wife wild will win wind window wine wing winner winter wire wise wish witch with within without woman wonder wood wool
  word work world worry worth would wrap write wrong yard year yellow yes yesterday yet young youth zero zone
  absolute abstract academic accurate achieve acquire actually adapt adequate adjust admire advance advantage afternoon
  agreement airport analysis announce apartment apparent appeal appoint approach approve argument arrange article
  assume atmosphere attitude attract audience authority automatic available awesome background balloon bargain barrier
  basement beginning behavior benefit bicycle biology birthday blanket boundary breakfast brilliant budget building
  business cabinet camera campaign cancel candidate capacity cartoon casual catalog category celebrate ceremony challenge
  champion character charity chemical chicken childhood chimney choice circuit citizen classic climate clothing collapse
  colleague combine comfort comment commit committee community compete complain complex concept conclude concrete
  confident confirm conflict connect conscious consider consist constant construct consume contact contest context
  continue contract contrast convince cooperate corridor courage creative criminal critical culture curious customer
  cycle dangerous daughter decade decision declare decorate decrease defend define delicate delight democracy depart
  deposit describe desire destroy determine develop device diagram dialogue digital dinosaur diploma direction disaster
  discount discover display distance distinct district disturb document domestic dramatic drawing economy edition educate
  effective elegant element emerge emotion emphasis employ encounter engineer enormous entertain entrance envelope
  equipment especially essential establish estimate evaluate eventually evidence evolve exactly examine excellent
  exchange exciting exclude exercise exhibit expand expect experience experiment explore export expression extend
  external extreme fabric facility familiar fantastic fashion feature february feedback festival fiction finally finance
  firework flexible flavor foreign forever formula fortune forward foundation fraction freedom frequent friendly frighten
  frontier function fundamental furniture gallery garbage general generate generous genius gesture glimpse goodness
  graduate grammar grateful greatest grocery guarantee guidance handsome happiness harbor hardware headline healthy
  heritage highway historic holiday homework horizon hospital household humor hungry hurricane identity illustrate
  imagine immediate immigrant impact implement impossible impress improve incident include increase indicate
  individual industry infant influence information initial injury innocent inquiry insight inspire install instance
  instead institute instruct instrument insurance intelligent intend interact interest internal internet interpret
  interview introduce invent investigate involve jewelry journal journey judgment kindergarten kitchen knowledge
  landscape language laughter launch lawyer leadership league lecture legend leisure liberty license lifetime lightning
  limited literature lightweight location logical loyalty luggage machine magazine magnetic maintain majority manager
  manufacture marathon marriage massive material meaning measure mechanic medicine medieval membership memorial mention
  message midnight military minimum minister miracle mission mistake modest moisture monitor monument mountain movement
  multiple murder muscle museum musician mystery narrative national natural navigate negative neighbor network neutral
  nightmare normally notebook nothing notice nowhere nuclear nursery obvious occasion occupy official operate opinion
  opponent opportunity opposite orchestra ordinary organic original outcome outdoor outline outstanding overcome overseas
  package painting palace parade paragraph parallel parents partner passage passenger passion pasta patience pattern
  payment peaceful peanut penalty pencil perfect perform perhaps permanent permission personal perspective physical
  picnic pillow pioneer planet plastic platform pleasure plenty plumber pocket poetry politics popular portion portrait
  position positive possess possible poverty powerful practical precious prepare presence preserve pressure pretend
  prevent previous primary principle priority privacy private probably problem procedure proceed produce profession
  professor profile progress project promote proper property protect protein protest provide province public publish
  purchase purpose pyramid quality quantity quarter question quickly quietly quotation rabbit radiation railroad rainbow
  reaction reality realize reasonable receipt receive recent recipe recognize recommend recover reduce reflect refrigerator
  refuse regard region regular relate relative release relevant reliable religion remain remarkable remember remind
  remote remove rental repair repeat replace reply report represent reputation request require rescue research resemble
  reserve resident resist resolve resource respect respond restaurant restore result retire reveal revenue review
  revolution reward rhythm romantic routine sailor salmon sandwich satisfy saturday sausage scatter schedule scholar
  science scissors scooter screen scripture search seasonal secretary section security select senate sensible sentence
  separate sequence serious servant session settle several shadow shampoo shelter shortly shoulder shower silence
  similar simply sincere singer situation skeleton sketch slight smooth society software soldier solution somebody
  something sometimes somewhere southern souvenir spaghetti special species spectacular speech spider spirit splendid
  sponsor spread squirrel stable stadium standard station statement statue stomach storage straight strange strategy
  stranger strength stretch strict stripe strong structure struggle student studio stuff stupid subject submit
  substance suburb success sudden suffer sufficient suggest summary summer sunlight supermarket supply support suppose
  surface surgeon surprise surround survey survive suspect sweater swimming symbol sympathy system tablet tactic
  talent teacher teaspoon technique technology telephone television temperature temple tennis terrible territory
  textbook thankful theater therapy thermometer thousand threaten thunder tidy together tomato tonight tourist toward
  towel tractor tradition traffic tragedy trailer training transfer transform translate transport travel treasure
  treatment tremendous triangle trophy tropical trouble trousers truck trumpet trustworthy tunnel turtle twelve
  ugly umbrella unable uncle underground understand underwear unexpected uniform union unique universe university
  unknown unless unusual upstairs urgent usually vacation vaccine valley valuable variety vegetable vehicle version
  victory village violent virtual visible vision visitor vitamin volume volunteer wardrobe warning warrior washing
  weakness wealthy weapon weather wedding weekend weight welcome western whatever wheelchair whenever whisper
  wilderness willing window wisdom without witness wonderful workshop worried worship wrestle writer yesterday
  youngster zebra
`);

/** Claude's guessing dictionary: categories + common English words (lowercase a-z, 3-12 letters, unique). */
export const DICTIONARY: string[] = (() => {
  const set = new Set<string>();
  for (const w of [...CATEGORIZED.map((c) => c.word), ...COMMON]) {
    if (/^[a-z]{3,12}$/.test(w)) set.add(w);
  }
  return [...set];
})();
