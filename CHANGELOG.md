# Changelog

What changed in each release, generated from the commit messages.

# [0.5.0](https://github.com/maxgfr/bracketeer/compare/v0.4.7...v0.5.0) (2026-12-27)


### Bug Fixes

* **web:** keep every score with the players who made it ([3df43b0](https://github.com/maxgfr/bracketeer/commit/3df43b02dbab3120dfe5a1633c717c274bec83ff))


### Features

* keep the data on a storage of your own ([6d4635d](https://github.com/maxgfr/bracketeer/commit/6d4635db8334b6a406f4cabb08caf3663f51ab18))

## [0.4.7](https://github.com/maxgfr/bracketeer/compare/v0.4.6...v0.4.7) (2026-12-24)


### Bug Fixes

* **web:** show the players' names beside their score fields ([f95c986](https://github.com/maxgfr/bracketeer/commit/f95c986e9bd2dff1d2cad6aa07c0a845e7776649))

## [0.4.6](https://github.com/maxgfr/bracketeer/compare/v0.4.5...v0.4.6) (2026-12-24)


### Bug Fixes

* **cli:** name the folder that cannot be written, not a tournament that is not there ([2674de3](https://github.com/maxgfr/bracketeer/commit/2674de3c077325af9a132aa1eebd733fbe73fa44))
* **cli:** refuse to replace a tournament with --as unless --force is given ([80155f0](https://github.com/maxgfr/bracketeer/commit/80155f0277f257d2b86b1e50bf7db7be85f90357))

## [0.4.5](https://github.com/maxgfr/bracketeer/compare/v0.4.4...v0.4.5) (2026-12-24)


### Bug Fixes

* **app:** do not store two changes that contradict each other ([a42e88b](https://github.com/maxgfr/bracketeer/commit/a42e88b75a7e0688420638aa655c04747f3dc497))
* **cli:** count the ratings in the table, as the app does ([74d9d58](https://github.com/maxgfr/bracketeer/commit/74d9d5894268b5225f983e475b1761655db07bb3))
* **cli:** do not take the tournament named after --json for its value ([9e75a07](https://github.com/maxgfr/bracketeer/commit/9e75a0799b02e6f1824abcb3b8659724031d3723))
* **cli:** keep both entrants when their names give the same id ([4c1ca6f](https://github.com/maxgfr/bracketeer/commit/4c1ca6fc27992295c639eacbdfff9f7dbabe4ff7))
* **cli:** keep every score when commands run at the same moment ([cd207c4](https://github.com/maxgfr/bracketeer/commit/cd207c4f7faabcccd89ce386289463c11d3e523b))
* **cli:** let a result reported after an undo replace the one already shared ([44e0359](https://github.com/maxgfr/bracketeer/commit/44e03597d963c64ac1c29420cc21aa0afa4ec8a0))
* **cli:** refuse a score that does not fit the fixture ([60369d8](https://github.com/maxgfr/bracketeer/commit/60369d89b31c94a6d81a1a1ac4b4c3a4d17bc90f))
* **cli:** show the table of the stage or group asked for ([31d2a40](https://github.com/maxgfr/bracketeer/commit/31d2a40c983c0e2970219814dbbc7f3d599b8052))
* **engine:** keep the private fields an edit from a watch link leaves out ([5dd478b](https://github.com/maxgfr/bracketeer/commit/5dd478b25c1a3efbbbea771913abd0016255509f))
* **engine:** keep what a field held while it was private out of a watch link ([f30b342](https://github.com/maxgfr/bracketeer/commit/f30b3422ad56ccfc32f0d0395bd735c1ecfafc7c))
* **engine:** schedule the deciding match after the grand final ([20d8ba2](https://github.com/maxgfr/bracketeer/commit/20d8ba2a03666ae559557fe158e79f5861a729db))
* **engine:** top up a knockout with the best runners-up, whatever their group ([5e90666](https://github.com/maxgfr/bracketeer/commit/5e90666d9a1baaabdb3dd7eee2ce27b6c310421c))

## [0.4.4](https://github.com/maxgfr/bracketeer/compare/v0.4.3...v0.4.4) (2026-12-24)


### Bug Fixes

* **engine:** respect venue capacity when planning schedules ([#19](https://github.com/maxgfr/bracketeer/issues/19)) ([fd99b03](https://github.com/maxgfr/bracketeer/commit/fd99b03d766fed96016acd28024117cf773d496f))

## [0.4.3](https://github.com/maxgfr/bracketeer/compare/v0.4.2...v0.4.3) (2026-12-24)


### Bug Fixes

* **engine:** finish a swiss stage that everybody has left ([ca50116](https://github.com/maxgfr/bracketeer/commit/ca501166b234215e4ecd1a4e9f028a6149d0ee6c))

## [0.4.2](https://github.com/maxgfr/bracketeer/compare/v0.4.1...v0.4.2) (2026-12-23)


### Bug Fixes

* **engine:** stop drawing somebody who has withdrawn ([eed9a78](https://github.com/maxgfr/bracketeer/commit/eed9a7882841ea007fd357625f879cc80aa47def))

## [0.4.1](https://github.com/maxgfr/bracketeer/compare/v0.4.0...v0.4.1) (2026-12-23)


### Bug Fixes

* **web:** stop asking for entrants that are already there ([8c945cc](https://github.com/maxgfr/bracketeer/commit/8c945ccf0c97e13f43c9cade0a2bef6a5719e32c))

# [0.4.0](https://github.com/maxgfr/bracketeer/compare/v0.3.4...v0.4.0) (2026-12-23)


### Features

* serve the site from its own domain ([03b532f](https://github.com/maxgfr/bracketeer/commit/03b532ff1088bb7c57a6e757f23ab84d7174cfcf))

## [0.3.4](https://github.com/maxgfr/bracketeer/compare/v0.3.3...v0.3.4) (2026-12-23)


### Bug Fixes

* **cli:** undo a correction together with the scores it cleared ([e8d0bf0](https://github.com/maxgfr/bracketeer/commit/e8d0bf004fa953c345ba66116838d495439aafaf))
* **engine:** clear the later scores a corrected result no longer belongs to ([e7910a4](https://github.com/maxgfr/bracketeer/commit/e7910a451205e24f5e88584b5bc35dfc89830b8c))
* **engine:** draw larger teams without repeating partners ([c30121e](https://github.com/maxgfr/bracketeer/commit/c30121e36953a406f7d40c017edf8ef55af79c4f))
* **engine:** draw partners each round when the rules ask for them ([cb189f4](https://github.com/maxgfr/bracketeer/commit/cb189f47d704184fcc7124dd555a131eb655ab3b))
* **engine:** keep both ladder challenges made on two devices apart ([f2d110c](https://github.com/maxgfr/bracketeer/commit/f2d110cb426a78e6640b31ec32899735fde41808))
* **engine:** keep numbers private after the field that held them is undone ([0d3faab](https://github.com/maxgfr/bracketeer/commit/0d3faab35f5507d9e525e6e7a7c6f140f875f55e))
* **engine:** schedule a fixture after the ones that decide its players ([a142e9f](https://github.com/maxgfr/bracketeer/commit/a142e9fe348a7c55ff70cc8af73f4cabab1bbc18))
* **web:** keep private fields when a watch tab saves the same tournament ([6783c12](https://github.com/maxgfr/bracketeer/commit/6783c1271867e66908ac8595801570578d89ee2a))
* **web:** keep the offline copy when an update is cut short ([b9c9229](https://github.com/maxgfr/bracketeer/commit/b9c9229e0d10165c6cdf808e338ddfe55dbb96cb))
* **web:** let a newer link take back a score its reader had already seen ([176a34b](https://github.com/maxgfr/bracketeer/commit/176a34b48cfcdb73a52df26d4c7778b43f494492))
* **web:** offer the file and the printed sheet when a tournament outgrows a link ([973997e](https://github.com/maxgfr/bracketeer/commit/973997e88e0c6f87a3942a5c3e631f6619169816))
* **web:** put scores left in localStorage together with the database copy ([625b4ff](https://github.com/maxgfr/bracketeer/commit/625b4ff62a0498312d82a5613ab90f73cdcca985))
* **web:** refuse a way of recording that no longer reads the results of a final ([b56d530](https://github.com/maxgfr/bracketeer/commit/b56d5306cb0c207e48e51ad8efe808f1960c274b))

## [0.3.3](https://github.com/maxgfr/bracketeer/compare/v0.3.2...v0.3.3) (2026-12-23)


### Bug Fixes

* **engine:** keep removed private fields out of watch links, and undone numbers unused ([babcaa2](https://github.com/maxgfr/bracketeer/commit/babcaa2329847664c421cde1559f3d201330eba9))
* **web:** keep every score, link and file, and make the ladder playable ([a85afb9](https://github.com/maxgfr/bracketeer/commit/a85afb975fa03721aae098e6eba71070bace5a09))
* **web:** keep the new tournament page within a phone when a name is long ([cf20415](https://github.com/maxgfr/bracketeer/commit/cf204150f69058e78d6ed0a39c8ec2d423822c93))
* **web:** open offline after one visit, and never mix two versions ([47abd13](https://github.com/maxgfr/bracketeer/commit/47abd13591a844bb182ea4b9fd5636c6fec4e112))

## [0.3.2](https://github.com/maxgfr/bracketeer/compare/v0.3.1...v0.3.2) (2026-12-02)


### Bug Fixes

* **skill:** pin the npx fallback to the released version and ask first ([#11](https://github.com/maxgfr/bracketeer/issues/11)) ([1c6634e](https://github.com/maxgfr/bracketeer/commit/1c6634e60a7070ca07eb118730e32229a4ba599a))

## [0.3.1](https://github.com/maxgfr/bracketeer/compare/v0.3.0...v0.3.1) (2026-11-02)


### Bug Fixes

* **deps:** Move to Vitest 5 and zod 4, and clear every high advisory ([#10](https://github.com/maxgfr/bracketeer/issues/10)) ([3a3bf3a](https://github.com/maxgfr/bracketeer/commit/3a3bf3a3e75b2765ffc3dff1b808206b4dc3f55e))

# [0.3.0](https://github.com/maxgfr/bracketeer/compare/v0.2.3...v0.3.0) (2026-10-08)


### Features

* **skill:** let the agent invoke bracketeer on request ([22337c8](https://github.com/maxgfr/bracketeer/commit/22337c82a4011033f8598a9a5bf9304545b40ea0))

## [0.2.3](https://github.com/maxgfr/bracketeer/compare/v0.2.2...v0.2.3) (2026-09-09)


### Bug Fixes

* **skills:** preserve manual invocation across agent hosts ([9623a68](https://github.com/maxgfr/bracketeer/commit/9623a68af3772143183b62180f6edfe815ace51b))

## [0.2.2](https://github.com/maxgfr/bracketeer/compare/v0.2.1...v0.2.2) (2026-08-25)


### Bug Fixes

* make bracketeer compatible with Codex ([8eb26be](https://github.com/maxgfr/bracketeer/commit/8eb26beb444319dd025901b7802d65cb00f4e2be))

## [0.2.1](https://github.com/maxgfr/bracketeer/compare/v0.2.0...v0.2.1) (2026-07-27)


### Bug Fixes

* stop the library dragging in a server framework ([281f6d7](https://github.com/maxgfr/bracketeer/commit/281f6d72148f62a01e7e4e144ce1eeaebd3e7b82))

# [0.2.0](https://github.com/maxgfr/bracketeer/compare/v0.1.0...v0.2.0) (2026-07-27)


### Features

* **cli:** fill in an entrant's custom fields ([90fb544](https://github.com/maxgfr/bracketeer/commit/90fb544831cf560c4b019dde0ef2c18ff7c8f451))
* ship the engine as an importable library ([efdc817](https://github.com/maxgfr/bracketeer/commit/efdc8177b45af0b08d4f459cd3425791c321b21f))


### Reverts

* the 0.2.0 that was tagged but never published ([d7ebade](https://github.com/maxgfr/bracketeer/commit/d7ebade4a3ddf831127bbd852048f6feec9812a0))
