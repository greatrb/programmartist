# A draft for LinkedIn

I've been building ProgrammArtist: a drawing app where a person and an agent share one
canvas. The idea is that a drawing is not pixels — it is strokes and layers, with
a colour, a width and a pressure on every mark.

That one decision changes everything downstream. The same file can be a PNG, a
300 dpi print, an SVG with one path per stroke, a vector PDF, or a `.paint` file
that reopens every mark. An agent paints with the same commands a finger does, and
everything it does is one undo step in the same drawing.

The same page carries **Screens**: frames, stacks, text, buttons, tokens and
components sit above the painted layers, and export as HTML/CSS, SwiftUI, a
Screens PDF or a page bundle. Draw first, then build the interface around it.

Two things were harder than I expected. The eraser: a path cannot say what it
erased, so a layer with an eraser is flattened for SVG and PDF. And the undo: a
script preview has to be a rehearsal, never the drawing it is replacing.

It's a zero-build web app, with a format, a command protocol and a JSON Schema,
and tests that replay the example drawing and check every export. Next is a
SwiftUI app for iPhone and Mac that reads the same file.

Repo: https://github.com/greatrb/paint
Live: https://paint-17lh.freemilk.app/

If you had a paper that both a hand and an agent could paint on, what would you
ask the agent to draw first?
