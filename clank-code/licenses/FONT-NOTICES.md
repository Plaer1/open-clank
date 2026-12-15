# Bundled font identity and notices

Embedded identities come from the shipped font name tables. [Asset fingerprints](BUNDLED-COMPONENTS.md#asset-fingerprints) identify the inspected variants.

| Files under static/fonts/ | Embedded identity/version | License evidence |
| --- | --- | --- |
| ComicClank-{style}.woff2, ComicClankMono-{style}.woff2 | Comic Clank and Comic Clank Mono 0.300 | Complete WOFF2 faces from the Comic Clank Project Authors. Both families include light, regular, medium, semibold and bold, each upright and italic. [Copyright and OFL 1.1](../static/fonts/ComicClank-OFL.txt) |
| ComicClankMono-Bold-Wordmark.woff2 | Comic Clank Mono Bold 0.300, weight 700 | Open Clank wordmark subset of the Comic Clank Project Authors' OTF; [copyright and OFL 1.1](../static/fonts/ComicClank-OFL.txt) |
| ComicNeue-Regular.woff2 | Comic Neue 2.003 | Embedded OFL-1.1; Craig Rozynski; [retained text](ComicNeue-OFL.txt) |
| custom/GohuFont.ttf | Untitled1 Regular 001.000; copyright 2025 Unknown | No embedded license/source; historical Gohu/WTFPL attribution is unverified for these bytes |
| FiraCode-{Light,Regular,SemiBold}.woff2 | Fira Code 6.002 | Embedded OFL-1.1; Fira Code Project Authors 2014–2021 |
| Fredoka-Variable.woff2 | Fredoka 2.001; weight 300–700, width 75–125 | Embedded OFL-1.1; Fredoka Project Authors 2016, Milena B. Brandão and Ben Nathan |
| Inter-{Regular,Medium,SemiBold}.woff2 | Inter 4.001; git-9221beed3 | Embedded OFL-1.1; Inter Project Authors 2016 |
| OpenDyslexic-{Regular,Bold}.woff2 | OpenDyslexic 0.990 | Unmodified [upstream WOFF2 faces](https://github.com/antijingoist/opendyslexic/tree/1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7/compiled). Embedded full OFL-1.1 and reserved-name notice; Abbie Gonzalez; [retained text](OpenDyslexic-OFL.txt) |

Fira Code upstream: https://github.com/tonsky/FiraCode. Inter: https://github.com/rsms/inter. Fredoka identifies https://github.com/hafontia/Fredoka-One in its copyright metadata; current Google Fonts sources are at https://github.com/google/fonts/tree/main/ofl/fredoka. Exact original download URLs and transformations are not recorded for these WOFF2s, but their embedded identity and OFL license statements are explicit.

## File named GohuFont.ttf

The prior acknowledgments named Hugo Chargois and WTFPL for GohuFont. The bundled file's name table reads `Untitled1`, `Version 001.000`, `Copyright (c) 2025, Unknown` and lacks license or source fields. Its SHA-256 differs from every TTF in the [Jack Lindsay conversion archive](https://font.gohu.org/GohuFont-TTF.zip) and [Guilherme Maeda conversion at 2e5e68a](https://github.com/koemaeda/gohufont-ttf/tree/2e5e68a8a54a127c3f61e7ba43f0e0834bf1bed0) that the [GohuFont homepage](https://font.gohu.org/) lists. The acquisition and licensing of these particular bytes remain unverified.

## FiraCode embedded copyright and license statement

```text
Copyright 2014-2021 The Fira Code Project Authors (https://github.com/tonsky/FiraCode)
This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: http://scripts.sil.org/OFL
```

## Fredoka embedded copyright and license statement

```text
Copyright 2016 The Fredoka Project Authors (https://github.com/hafontia/Fredoka-One)
This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: http://scripts.sil.org/OFL
```

## Inter- embedded copyright and license statement

```text
Copyright 2016 The Inter Project Authors
This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: http://scripts.sil.org/OFL
```

## SIL Open Font License 1.1 (applies to the identified OFL fonts in this notice)

```text
-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
