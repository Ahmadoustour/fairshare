import zlib
import struct
import os

def create_png(width, height, draw_func, filepath):
    # RGBA raw data
    raw_data = bytearray()
    for y in range(height):
        raw_data.append(0)  # filter type 0 (None)
        for x in range(width):
            r, g, b, a = draw_func(x, y, width, height)
            raw_data.extend([r, g, b, a])
    
    # PNG signature
    png = b'\x89PNG\r\n\x1a\n'
    
    # IHDR chunk
    ihdr_data = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    ihdr_crc = zlib.crc32(b'IHDR' + ihdr_data)
    png += struct.pack('>I', len(ihdr_data)) + b'IHDR' + ihdr_data + struct.pack('>I', ihdr_crc)
    
    # IDAT chunk
    compressed = zlib.compress(bytes(raw_data), 9)
    idat_crc = zlib.crc32(b'IDAT' + compressed)
    png += struct.pack('>I', len(compressed)) + b'IDAT' + compressed + struct.pack('>I', idat_crc)
    
    # IEND chunk
    iend_crc = zlib.crc32(b'IEND')
    png += struct.pack('>I', 0) + b'IEND' + struct.pack('>I', iend_crc)
    
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, 'wb') as f:
        f.write(png)

def draw_icon(x, y, w, h, is_maskable=False):
    # Normalized coords (-1 to 1)
    nx = (x / (w - 1)) * 2 - 1
    ny = (y / (h - 1)) * 2 - 1
    r_dist = (nx**2 + ny**2)**0.5
    
    # Background color: Deep modern slate/emerald branding
    # Corner radius calculation
    if is_maskable:
        # Full bleed dark background
        bg_r, bg_g, bg_b = 11, 14, 20  # #0B0E14
    else:
        # Squircle / rounded rect with anti-aliasing
        # Superellipse |nx|^4 + |ny|^4 <= 0.8^4
        squircle = (abs(nx)**4.5 + abs(ny)**4.5)**(1/4.5)
        if squircle > 0.88:
            return (0, 0, 0, 0)  # transparent outside squircle
        bg_r, bg_g, bg_b = 15, 23, 42  # #0F172A

    # Center scale / symbol in safe zone (within r_dist < 0.5)
    # Circle badge in center
    scale = 0.55 if is_maskable else 0.65
    badge_dist = ((nx/scale)**2 + (ny/scale)**2)**0.5
    
    if badge_dist < 0.75:
        # Emerald gradient badge
        # #10B981 to #059669
        t = (ny/scale + 0.75) / 1.5
        t = max(0.0, min(1.0, t))
        er = int(16 * (1-t) + 5 * t)
        eg = int(185 * (1-t) + 150 * t)
        eb = int(129 * (1-t) + 105 * t)
        
        # Draw white scales / fair symbol inside (horizontal balance bar + two pans + vertical beam)
        # Vertical beam: nx between -0.04 and 0.04, ny between -0.4 and 0.3
        bar_w = 0.035 * scale
        beam_h = 0.35 * scale
        if abs(nx) < bar_w and -beam_h < ny < beam_h * 0.9:
            return (255, 255, 255, 255)
        
        # Horizontal top beam: ny between -0.15*scale and -0.10*scale, nx between -0.4*scale and 0.4*scale
        if abs(ny - (-0.12*scale)) < 0.025*scale and abs(nx) < 0.4*scale:
            return (255, 255, 255, 255)
            
        # Left pan triangle/strings
        if abs(nx - (-0.35*scale)) < 0.015*scale and -0.12*scale < ny < 0.1*scale:
            return (255, 255, 255, 255)
        # Right pan triangle/strings
        if abs(nx - (0.35*scale)) < 0.015*scale and -0.12*scale < ny < 0.1*scale:
            return (255, 255, 255, 255)
            
        # Left pan dish: ny around 0.1*scale, nx between -0.45*scale and -0.25*scale
        if abs(ny - 0.1*scale) < 0.02*scale and abs(nx - (-0.35*scale)) < 0.12*scale:
            return (255, 255, 255, 255)
        # Right pan dish: ny around 0.1*scale, nx between 0.25*scale and 0.45*scale
        if abs(ny - 0.1*scale) < 0.02*scale and abs(nx - (0.35*scale)) < 0.12*scale:
            return (255, 255, 255, 255)
            
        # Base stand: ny between 0.28*scale and 0.33*scale, nx between -0.2*scale and 0.2*scale
        if abs(ny - 0.30*scale) < 0.02*scale and abs(nx) < 0.22*scale:
            return (255, 255, 255, 255)

        return (er, eg, eb, 255)
        
    return (bg_r, bg_g, bg_b, 255)

def main():
    print("Generating PWA icons...")
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    pub_dir = os.path.join(base_dir, "public")
    os.makedirs(pub_dir, exist_ok=True)
    # 192x192
    create_png(192, 192, lambda x, y, w, h: draw_icon(x, y, w, h, False), os.path.join(pub_dir, "pwa-192x192.png"))
    # 512x512
    create_png(512, 512, lambda x, y, w, h: draw_icon(x, y, w, h, False), os.path.join(pub_dir, "pwa-512x512.png"))
    # 512x512 Maskable
    create_png(512, 512, lambda x, y, w, h: draw_icon(x, y, w, h, True), os.path.join(pub_dir, "pwa-maskable-512x512.png"))
    # 180x180 Apple Touch Icon
    create_png(180, 180, lambda x, y, w, h: draw_icon(x, y, w, h, False), os.path.join(pub_dir, "apple-touch-icon.png"))
    print("Done generating PNG icons!")

if __name__ == "__main__":
    main()
