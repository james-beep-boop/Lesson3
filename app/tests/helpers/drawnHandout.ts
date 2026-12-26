const box = {
  alt: 'A square cell',
  h: 20,
  w: 20,
  shapes: [{ t: 'rect', x: 2, y: 2, w: 16, h: 16, line: '112233' }],
}

export const drawnHandout = {
  aids: [
    {
      title: 'Look at the model',
      kind: 'reference_sheet',
      sections: [
        {
          figure: box,
          after_figure: 'Label the drawing.',
          table: [['', { figure: box }]],
          cards: [{ figure: box, text: '' }, ''],
        },
      ],
      answers: [],
    },
  ],
}
