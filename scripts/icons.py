import cairocffi as c
G, W, Y = (0x0a/255, 0x6c/255, 0x4e/255), (1, 1, 1), (1, 0xc2/255, 0x33/255)
def draw(size, scale, path):
    s = c.ImageSurface(c.FORMAT_ARGB32, size, size); x = c.Context(s); x.scale(size/512, size/512)
    x.set_source_rgb(*G); x.paint(); x.translate(256, 256); x.scale(scale, scale); x.translate(-256, -256)
    # a receipt with a torn lower edge
    x.set_source_rgb(*W); l, r, t, b, rad = 142, 370, 98, 398, 34
    x.new_path(); x.arc(l+rad, t+rad, rad, 3.14159, 4.71239); x.arc(r-rad, t+rad, rad, -1.5708, 0); x.line_to(r, b)
    n = 6; w = (r-l)/n
    for i in range(n): x.line_to(r-w*(i+.5), b-26); x.line_to(r-w*(i+1), b)
    x.close_path(); x.fill()
    x.set_line_cap(c.LINE_CAP_ROUND); x.set_line_width(22); x.set_source_rgb(*G)
    for y, e in ((168, 326), (222, 288)): x.move_to(186, y); x.line_to(e, y); x.stroke()
    x.set_source_rgb(*Y); x.set_line_width(44); x.move_to(208, 300); x.line_to(304, 300); x.stroke()
    s.write_to_png(path)
draw(192, 1.12, "public/icon-192.png"); draw(512, 1.12, "public/icon-512.png"); draw(512, .84, "public/icon-maskable.png"); draw(180, 1.0, "public/apple-touch-icon.png")
