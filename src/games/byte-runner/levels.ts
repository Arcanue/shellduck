/**
 * Byte Runner levels: hand-made ASCII maps plus a color theme each.
 * Legend (see parseLevel in logic.ts):
 *   # circuit board   S server rack   = steel girder   < > conveyors   - data platform (one-way)
 *   ^ spike glitch    | firewall beam s spring          o bit           * golden chip (+1 life)
 *   c checkpoint      w crawling bug  f flying bug      HHHH / VVVV moving platforms
 *   P start           O deploy portal
 */

export interface Theme {
  skyTop: string;
  skyBottom: string;
  star: string;
  /** Far parallax layer: silhouettes and their blinking lights. */
  far: string;
  farLit: string[];
  backdrop: 'racks' | 'clouds';
  /** `#` tiles. */
  ground: { bg: string; fg: string; via: string; top: string };
  /** `S` tiles. */
  rack: { bg: string; fg: string; led: string[] };
  /** `=` tiles. */
  girder: { bg: string; fg: string; top: string };
  platform: string;
  accent: string;
  accent2: string;
}

export interface LevelDef {
  name: string;
  tip: string;
  /** Seconds; every second under par is worth a time bonus. */
  par: number;
  theme: Theme;
  map: string[];
}

const RACK = { bg: '#222A3C', fg: '#3C4864', led: ['#59C46A', '#5FC4C4', '#E8C26B'] };

export const THEMES = {
  BOOT: {
    skyTop: '#060A12',
    skyBottom: '#0D1C22',
    star: '#3A5068',
    far: '#0E2329',
    farLit: ['#2E8A5A', '#7BD88F', '#C9A24B'],
    backdrop: 'racks',
    ground: { bg: '#123A26', fg: '#25683F', via: '#C9A24B', top: '#6FE39A' },
    rack: RACK,
    girder: { bg: '#24402F', fg: '#3F6B4E', top: '#9EE6B4' },
    platform: '#7BD88F',
    accent: '#59C46A',
    accent2: '#C9F27B',
  },
  FARM: {
    skyTop: '#07080F',
    skyBottom: '#141A2C',
    star: '#3B4566',
    far: '#171D33',
    farLit: ['#5B8DEF', '#5FC4C4', '#E8C26B', '#59C46A'],
    backdrop: 'racks',
    ground: { bg: '#1E2638', fg: '#34405C', via: '#5FC4C4', top: '#8FB4F0' },
    rack: RACK,
    girder: { bg: '#283149', fg: '#46557A', top: '#9DB6E8' },
    platform: '#5FC4C4',
    accent: '#5FC4C4',
    accent2: '#5B8DEF',
  },
  FIRE: {
    skyTop: '#100407',
    skyBottom: '#2C0D0E',
    star: '#5E2A26',
    far: '#26090C',
    farLit: ['#E5534B', '#F08A3E', '#F2D45C'],
    backdrop: 'racks',
    ground: { bg: '#38130F', fg: '#66261C', via: '#F08A3E', top: '#FF9A4D' },
    rack: { bg: '#2E1616', fg: '#55302A', led: ['#E5534B', '#F08A3E', '#F2D45C'] },
    girder: { bg: '#3A1C18', fg: '#6A3A2E', top: '#FFB36B' },
    platform: '#F08A3E',
    accent: '#F08A3E',
    accent2: '#F2D45C',
  },
  CLOUD: {
    skyTop: '#140C28',
    skyBottom: '#3A2252',
    star: '#9A80C8',
    far: '#2C1D48',
    farLit: ['#F28FB4', '#C48DE0'],
    backdrop: 'clouds',
    ground: { bg: '#3A2C5A', fg: '#5E4A8E', via: '#F28FB4', top: '#E8B4F0' },
    rack: { bg: '#30264E', fg: '#4E4078', led: ['#F28FB4', '#C48DE0', '#5FC4C4'] },
    girder: { bg: '#3A2C5A', fg: '#6A56A0', top: '#F0C4F8' },
    platform: '#E8B4F0',
    accent: '#F28FB4',
    accent2: '#C48DE0',
  },
} satisfies Record<string, Theme>;

/** Template literal -> rows (drops the leading/trailing blank line). */
function rows(s: string): string[] {
  return s.replace(/^\n/, '').replace(/\n$/, '').split('\n');
}

export const LEVELS: LevelDef[] = [
  {
    name: 'BOOT SECTOR',
    tip: 'Hop the gaps, stomp the bugs, find the portal',
    par: 70,
    theme: THEMES.BOOT,
    map: rows(`



                                                                                                                         *
                                                                                                                                                                                                  ######
                                                                                                                                                                                                  ######
                                                                                                                                                                                                  ######
                                                                                                                                                                                                  ######
                                                                                                                                                               oooo                               ######
                                                                                                                         oo                                   -----                               ######
                                                                                                                        ####                                                                      ######
                       o o o    oooo               ooooo                 o o o                                       oo ####      f                                                               ######
                                                  -------    oooo                                oooo               ########                 ooooo      -----                                     ######
                                                                                                ------           oo ########                                                                      ######
                        ###                                                                                     ############                                         o  o  o  o  o                ######
   P      o o o o o     ###                   w                           ^^^      w     c                      ############      o o o o                         w        w            O         ######
################################    ########################      ##########################              ##################################       #####################################################
################################    ########################      ##########################              ##################################       #####################################################
################################    ########################      ##########################              ##################################       #####################################################
################################    ########################      ##########################              ##################################       #####################################################
`),
  },
  {
    name: 'SERVER FARM',
    tip: 'Conveyors, springs and lifts ahead',
    par: 90,
    theme: THEMES.FARM,
    map: rows(`




                                                                                                                                                                                                                                  SSSSSS
                                                                                                                                                                *                                                                 SSSSSS
                                                                                                                                                                                                                                  SSSSSS
                                                                                                                                                           o o o o o o                                                            SSSSSS
                                                                                                                                                          SSSSSSSSSSSSS                                                           SSSSSS
                             oo                                                             oooo                                                          SSSSSSSSSSSSS                                                           SSSSSS
                                                                                           ------                  f                                                                                                              SSSSSS
                    ooo     SSS     ooo                                 oooooo                                                                                                    f                      oooo       f             SSSSSS
                            SSS           ooooo         ooooo ooooo                     SSS                 o o o o o o           o o o o o o                                              oooooo       -----                     SSSSSS
                    SSS     SSS     SSS                                                 SSS                               oooo                                                                                                    SSSSSS
                    SSS     SSS     SSS                                                 SSS              HHHH             SSSS HHHH                                                                                               SSSSSS
  P     o o o o     SSS w   SSS w   SSS                   ^     ^                   w   SSS      w   c                    SSSS                        s       w         c       w      w                       w          O       SSSSSS
==========================================     ===>>>>>>>>>>>>>>>>>>>>>        =========================                  SSSS                =============================<<<<<<<<<<<<<<<=      =================================SSSSSS
==========================================     ========================        =========================                  SSSS                =============================================      =================================SSSSSS
==========================================     ========================        =========================                  SSSS                =============================================      =================================SSSSSS
==========================================     ========================        =========================                  SSSS                =============================================      =================================SSSSSS
`),
  },
  {
    name: 'THE FIREWALL',
    tip: 'Time your runs through the beams',
    par: 110,
    theme: THEMES.FIRE,
    map: rows(`



                                                                                                        ###                 ###
                                                                                                        ###                 ###           *                                                                                               ######
                                                                                                        ###                 ###                                                                                                           ######
              ###                                         #########                                      |   ooooo   ooooo   |                                                                                                            ######
              ###                                         #########                   f                  |                   |        oooooooooo                                      #########################                           ######
              ###                                         #########                                      |                   |                                                        #########################                           ######
              ###                                         #########                           o o o o    |    ^^^ w   ^^^    |    c                                                   #########################                           ######
               |                                            |   |                           #########################################                       f            ooooo        #########################                           ######
               |            oo    oo          oooooo        |   |                           #########################################                                                 #########################                           ######
               |                                            |   |                           #########################################                                                     |      |      |                     f           ######
               |            ##    ##                        |   |                           #########################################                                 ###     ###         |      |      |                                 ######
               |            ##    ##                        |   |                           #########################################                                 ###     ###         |      |      |                                 ######
  P       ooo  |  ooo   ^^^^##^^^^##^^^^   w                |   |     w     w  c            #########################################                   w       w     ###^^^^^###         | oooo | oooo |   c       w               O     ######
##############################################      #############################   VVVV    #########################################             ##############################################################################################
##############################################      #############################           #########################################             ##############################################################################################
##############################################      #############################           #########################################             ##############################################################################################
##############################################      #############################^^^^^^^^^^^#########################################             ##############################################################################################
`),
  },
  {
    name: 'CLOUD LAYER',
    tip: 'No floor up here: tap jump twice',
    par: 120,
    theme: THEMES.CLOUD,
    map: rows(`


                                                                                                                                                                                                                                                      ====
                                                                         *                                                                                                                                                                            ====
                                                                                                                                                                                               oooo                                                   ====
                                                                                                                          f                                                                   ------                                                  ====
                                                                                                                                                                                                                                                      ====
                                                               ooooo                                                                                                                                                                                  ====
                                                              -------                                                                                                                                     w        oooo                               ====
                                                                                  w  c                                w       oooooooooo                                                               ========   -----                               ====
                                                                            ===========                          ============                                               f                          ========                                       ====
                                                                            ===========                          ============                                                                                                                         ====
                                                    o o o o o                                     ooooo                                    -----                                                                           f                          ====
                             oooo                                                                =======                                                                                s                                         w         O         ====
                            ------               HHHH                                     ----   =======                                                                              =======                               ==============================
                   oooo                                            s                                                                              -----       c      HHHH             =======                               ==============================
        o o o     ------                  w                     =======                          f                                                       ==========
   P                                 ==========                 =======                                    VVVV                                          ==========
===============                      ==========
===============
===============
===============
===============
===============
`),
  },
];
