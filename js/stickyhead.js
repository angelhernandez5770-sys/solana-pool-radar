// Mantiene --header-h igual a la altura real del header.
//
// La cabecera de la tabla es sticky y tiene que pegarse justo debajo del header de
// la página. Con un valor fijo en el CSS no vale: el header crece cuando el título
// o los controles se parten en dos líneas, y entonces tapa la cabecera o deja un
// hueco por el que asoman las filas al hacer scroll.

const header = document.querySelector('header');
if (header) {
  const sync = () => {
    document.documentElement.style.setProperty('--header-h', Math.round(header.getBoundingClientRect().height) + 'px');
  };
  sync();
  if (window.ResizeObserver) new ResizeObserver(sync).observe(header);
  else window.addEventListener('resize', sync);
}
