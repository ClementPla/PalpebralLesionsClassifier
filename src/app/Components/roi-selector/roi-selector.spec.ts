import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RoiSelector } from './roi-selector';

describe('RoiSelector', () => {
  let component: RoiSelector;
  let fixture: ComponentFixture<RoiSelector>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RoiSelector]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RoiSelector);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
